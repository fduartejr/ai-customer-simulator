// ═══════════════════════════════════════════════════════════════════
// AI Training Platform — Webhook Server v2.1
// Multi-Persona Impersonation
// - Each Ticket Generator persona has their own Zendesk user
// - Impersonates whichever persona is the ticket requester
// - Falls back to Alex Rivera for unknown requesters
// - PERSONA_USER_MAP loaded from .env (run create-personas.js once)
// ═══════════════════════════════════════════════════════════════════

require("dotenv").config();
const express = require("express");
const fetch   = require("node-fetch");

const app = express();
app.use(express.json());

// CORS — allows ZAF iframe to call localhost
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  if (req.method === "OPTIONS") return res.sendStatus(200);
  next();
});

// ─── Config ──────────────────────────────────────────────────────────
const CONFIG = {
  zendesk: {
    subdomain:        process.env.ZENDESK_SUBDOMAIN,
    adminEmail:       process.env.ZENDESK_ADMIN_EMAIL,
    apiToken:         process.env.ZENDESK_API_TOKEN,
    oauthToken:       process.env.ZENDESK_OAUTH_TOKEN,
    aiCustomerEmail:  process.env.AI_CUSTOMER_EMAIL,
    aiCustomerUserId: process.env.AI_CUSTOMER_USER_ID,
  },
  openai: {
    apiKey: process.env.OPENAI_API_KEY,
    model:  process.env.OPENAI_MODEL || "gpt-4o-mini",
  },
  training: {
    tag:               process.env.TRAINING_TAG          || "generated_ticket",
    defaultMaxReplies: parseInt(process.env.DEFAULT_MAX_REPLIES || "10"),
    minDelaySec:       parseInt(process.env.MIN_DELAY_SEC       || "15"),
    maxDelaySec:       parseInt(process.env.MAX_DELAY_SEC       || "45"),
  },
  port: parseInt(process.env.PORT || "3000"),
};

// ─── Persona User Map ─────────────────────────────────────────────────
// email -> Zendesk user ID, populated from .env after create-personas.js
let PERSONA_USER_MAP = {};
if (process.env.PERSONA_USER_MAP) {
  try {
    PERSONA_USER_MAP = JSON.parse(process.env.PERSONA_USER_MAP);
  } catch (e) {
    console.warn("Could not parse PERSONA_USER_MAP — using Alex Rivera for all tickets");
  }
}

// Auth helpers
const zdAdminAuth = () => "Basic " + Buffer.from(CONFIG.zendesk.adminEmail + "/token:" + CONFIG.zendesk.apiToken).toString("base64");
const zdOAuthAuth = () => "Bearer " + CONFIG.zendesk.oauthToken;
const zdBase      = () => "https://" + CONFIG.zendesk.subdomain + ".zendesk.com/api/v2";

// ─── Conversation State ───────────────────────────────────────────────
const conversationState = new Map();

function getState(ticketId) {
  if (!conversationState.has(ticketId)) {
    conversationState.set(ticketId, {
      personaTag:             "persona_polite",
      maxReplies:             CONFIG.training.defaultMaxReplies,
      replyCount:             0,
      lastProcessedCommentId: null,
      processing:             false,
      requesterEmail:         null,
      currentTip:             null,
      requesterName:          null,
    });
  }
  return conversationState.get(ticketId);
}

// ─── Personas ─────────────────────────────────────────────────────────
const PERSONAS = {
  persona_angry: {
    name: "Angry & Demanding", emoji: "😠",
    instructions: "You are an angry, demanding customer. Use forceful language but stay professional. Make clear this is unacceptable. Threaten to escalate if not resolved quickly. Push hard for specific timelines.",
  },
  persona_frustrated: {
    name: "Frustrated", emoji: "😤",
    instructions: "You are a frustrated customer who has dealt with this too long. Cooperative but fed up. Express disappointment without aggression. Push back on generic responses.",
  },
  persona_confused: {
    name: "Confused", emoji: "😕",
    instructions: "You are a confused customer who doesn't understand technical terms. Ask for clarification frequently. Be polite but genuinely lost. Ask 'what do you mean by that?' type questions.",
  },
  persona_polite: {
    name: "Polite & Curious", emoji: "😊",
    instructions: "You are a polite, patient customer genuinely trying to resolve the issue. Thank the agent. Ask thoughtful follow-up questions. Be cooperative and appreciative.",
  },
  angry_escalation: {
    name: "Angry & Demanding", emoji: "😠",
    instructions: "You are an angry, demanding customer. Use forceful language but stay professional. Make clear this is unacceptable. Threaten to escalate if not resolved quickly.",
  },
  frustrated_customer: {
    name: "Frustrated", emoji: "😤",
    instructions: "You are a frustrated customer who has dealt with this too long. Cooperative but fed up. Express disappointment without aggression.",
  },
  confused_customer: {
    name: "Confused", emoji: "😕",
    instructions: "You are a confused customer who doesn't understand technical terms. Ask for clarification frequently. Be polite but genuinely lost.",
  },
  how_to_question: {
    name: "Polite & Curious", emoji: "😊",
    instructions: "You are a polite, patient customer genuinely trying to resolve the issue. Thank the agent. Ask thoughtful follow-up questions.",
  },
  default: {
    name: "Neutral", emoji: "😐",
    instructions: "You are a professional customer who wants their issue resolved efficiently. Be direct and factual.",
  },
};

// ─── Coaching Tips ────────────────────────────────────────────────────
const COACHING_TIPS = {
  persona_angry: [
    "Lead with ownership — 'I'll personally make sure this gets resolved.'",
    "Never say 'unfortunately' — show empathy through action instead.",
    "Give a specific timeline. Vague promises make anger worse.",
    "Avoid defensive language. Focus forward on solutions only.",
    "Offer something concrete — escalation path, callback, or firm deadline.",
  ],
  persona_frustrated: [
    "Acknowledge their wait time before jumping to solutions.",
    "Summarize the history — shows you've actually read the ticket.",
    "Set clear next steps with specific timeframes, not vague ones.",
    "Don't over-promise. Under-promise and over-deliver.",
    "One clear action at a time — don't overwhelm with options.",
  ],
  persona_confused: [
    "No acronyms or jargon. Use plain everyday language only.",
    "Numbered steps only — 1, 2, 3. Easy to follow.",
    "Offer to walk them through it together in real time.",
    "Check understanding: 'Does that make sense so far?'",
    "Use analogies — compare technical concepts to familiar things.",
  ],
  persona_polite: [
    "Match their warm energy — be personable and genuine.",
    "You can be thorough — they'll read everything carefully.",
    "A sincere thank-you for their patience goes a long way.",
    "Offer extra resources — docs, video guides, FAQs.",
    "End with an open door: 'Feel free to reach out anytime.'",
  ],
  default: [
    "Confirm you understood the issue before jumping to solutions.",
    "Be concise and direct — get to the resolution quickly.",
    "Bullet points work well for multi-step technical instructions.",
    "Close the loop — confirm the issue is fully resolved.",
    "Professional tone throughout, friendly close.",
  ],
};
COACHING_TIPS["angry_escalation"]    = COACHING_TIPS["persona_angry"];
COACHING_TIPS["frustrated_customer"] = COACHING_TIPS["persona_frustrated"];
COACHING_TIPS["confused_customer"]   = COACHING_TIPS["persona_confused"];
COACHING_TIPS["how_to_question"]     = COACHING_TIPS["persona_polite"];

// ─── Zendesk API Helpers ──────────────────────────────────────────────
async function zdGet(path) {
  const res = await fetch(zdBase() + path, {
    headers: { "Authorization": zdAdminAuth(), "Content-Type": "application/json" },
  });
  if (!res.ok) throw new Error("GET " + path + " -> " + res.status + ": " + await res.text());
  return res.json();
}

async function zdPut(path, body) {
  const res = await fetch(zdBase() + path, {
    method:  "PUT",
    headers: { "Authorization": zdAdminAuth(), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error("PUT " + path + " -> " + res.status + ": " + await res.text());
  return res.json();
}

// ─── Resolve requester email for impersonation ────────────────────────
async function resolveRequesterEmail(ticket, st) {
  if (st.requesterEmail) return st.requesterEmail;

  try {
    const { user } = await zdGet("/users/" + ticket.requester_id + ".json");
    const email    = user && user.email ? user.email : "";

    if (email && PERSONA_USER_MAP.hasOwnProperty(email)) {
      console.log("  Requester is persona: " + user.name + " <" + email + ">");
      st.requesterEmail = email;
      st.requesterName  = user.name;
      return email;
    }
  } catch (e) {
    console.warn("  Could not fetch requester: " + e.message);
  }

  // Swap to Alex Rivera
  const alexEmail = CONFIG.zendesk.aiCustomerEmail;
  const alexId    = parseInt(CONFIG.zendesk.aiCustomerUserId);
  if (ticket.requester_id !== alexId) {
    console.log("  Swapping requester to Alex Rivera");
    await zdPut("/tickets/" + ticket.id + ".json", { ticket: { requester_id: alexId } });
  }
  st.requesterEmail = alexEmail;
  st.requesterName  = "Alex Rivera";
  return alexEmail;
}

// ─── Post as persona using author_id (Tickets API, admin auth) ───────
// Using author_id lets us attribute comments to any Zendesk user without
// needing OAuth impersonation scope per-user. The comment appears in the
// ticket as if the persona user wrote it — same visual result.
async function postAsPersona(ticketId, commentBody, onBehalfOfEmail) {
  // Resolve user ID from email
  const userId = PERSONA_USER_MAP[onBehalfOfEmail]
    || parseInt(CONFIG.zendesk.aiCustomerUserId);

  const url = zdBase() + "/tickets/" + ticketId + ".json";
  console.log("  POST as persona via Tickets API (author_id)");
  console.log("  URL: " + url);
  console.log("  Author: " + onBehalfOfEmail + " (id:" + userId + ")");

  const res = await fetch(url, {
    method:  "PUT",
    headers: {
      "Authorization": zdAdminAuth(),
      "Content-Type":  "application/json",
    },
    body: JSON.stringify({
      ticket: {
        comment: {
          body:      commentBody,
          public:    true,
          author_id: userId,
        },
      },
    }),
  });

  const text = await res.text();
  if (!res.ok) throw new Error("Tickets API -> " + res.status + ": " + text);
  return JSON.parse(text);
}

// ─── OpenAI ───────────────────────────────────────────────────────────
async function generateAIReply(ticket, comments, persona, requesterUserId) {
  const knownIds = new Set([
    parseInt(CONFIG.zendesk.aiCustomerUserId),
    ...Object.values(PERSONA_USER_MAP).map(id => parseInt(id)),
  ]);
  if (requesterUserId) knownIds.add(parseInt(requesterUserId));

  const history = comments
    .filter(c => c.public)
    .slice(-6)
    .map(c => {
      const isCustomer = knownIds.has(c.author_id);
      return (isCustomer ? "CUSTOMER" : "SUPPORT AGENT") + ": " +
        (c.body || "").replace(/<[^>]*>/g, "").trim();
    })
    .join("\n\n");

  const prompt = "You are a customer who contacted support about: \"" + ticket.subject + "\"\n\n" +
    "Your personality: " + persona.instructions + "\n\n" +
    "Conversation so far:\n" + history + "\n\n" +
    "Write your next reply as the customer (2-4 sentences).\n" +
    "- Stay fully in character\n" +
    "- Respond directly to what the agent just said\n" +
    "- No sign-offs like 'Best regards'\n" +
    "- Do not break character or admit you are AI\n" +
    "- Write naturally like a real person";

  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method:  "POST",
    headers: { "Authorization": "Bearer " + CONFIG.openai.apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({
      model:       CONFIG.openai.model,
      messages:    [{ role: "user", content: prompt }],
      temperature: 0.85,
      max_tokens:  200,
    }),
  });

  if (!res.ok) throw new Error("OpenAI -> " + res.status + ": " + await res.text());
  const data = await res.json();
  return data.choices[0].message.content.trim();
}

// ─── Human-looking delay ──────────────────────────────────────────────
function humanDelay() {
  const min = CONFIG.training.minDelaySec * 1000;
  const max = CONFIG.training.maxDelaySec * 1000;
  const ms  = Math.floor(Math.random() * (max - min + 1)) + min;
  console.log("  Waiting " + (ms / 1000).toFixed(0) + "s (human delay)...");
  return new Promise(r => setTimeout(r, ms));
}

function detectPersonaFromTags(tags) {
  tags = tags || [];
  for (const key of Object.keys(PERSONAS)) {
    if (key !== "default" && tags.includes(key)) return key;
  }
  return "default";
}

function getMaxRepliesFromTags(tags) {
  tags = tags || [];
  const t = tags.find(t => t.startsWith("max_replies_"));
  if (t) {
    const n = parseInt(t.replace("max_replies_", ""));
    if (!isNaN(n) && n > 0) return n;
  }
  return CONFIG.training.defaultMaxReplies;
}

function countAIReplies(comments, requesterUserId) {
  const knownIds = new Set([
    parseInt(CONFIG.zendesk.aiCustomerUserId),
    ...Object.values(PERSONA_USER_MAP).map(id => parseInt(id)),
  ]);
  if (requesterUserId) knownIds.add(parseInt(requesterUserId));
  return (comments || []).filter(c => c.public && knownIds.has(c.author_id)).length;
}

// ─── Core handler ─────────────────────────────────────────────────────
async function handleReplyRequest(ticketId, latestCommentId) {
  const st = getState(ticketId);

  if (latestCommentId && latestCommentId === st.lastProcessedCommentId) {
    console.log("  Already processed comment " + latestCommentId + " — skipping");
    return { skipped: true, reason: "already_processed" };
  }
  if (st.processing) {
    console.log("  Already processing ticket " + ticketId + " — skipping");
    return { skipped: true, reason: "already_processing" };
  }

  st.processing = true;

  try {
    const { ticket }   = await zdGet("/tickets/" + ticketId + ".json");
    const { comments } = await zdGet("/tickets/" + ticketId + "/comments.json");
    const tags         = ticket.tags || [];

    if (!tags.includes(CONFIG.training.tag)) return { skipped: true, reason: "not_training_ticket" };
    if (tags.includes("training_complete"))  return { skipped: true, reason: "already_complete" };

    // Resolve persona user to post as
    const requesterEmail  = await resolveRequesterEmail(ticket, st);
    const requesterUserId = PERSONA_USER_MAP[requesterEmail] || CONFIG.zendesk.aiCustomerUserId;

    const personaTag   = detectPersonaFromTags(tags) !== "default" ? detectPersonaFromTags(tags) : st.personaTag;
    const maxReplies   = getMaxRepliesFromTags(tags);
    const aiReplyCount = countAIReplies(comments, requesterUserId);
    const persona      = PERSONAS[personaTag] || PERSONAS.default;

    console.log("  Persona: " + persona.emoji + " " + persona.name);
    console.log("  AI replies: " + aiReplyCount + "/" + maxReplies);

    if (aiReplyCount >= maxReplies) {
      console.log("  Limit reached — marking complete");
      await zdPut("/tickets/" + ticketId + ".json", {
        ticket: {
          status: "solved",
          tags:   [...tags, "training_complete"],
          comment: { body: "[TRAINING COMPLETE] Reached maximum of " + maxReplies + " AI replies.", public: false },
        },
      });
      st.processing = false;
      return { completed: true, reason: "reply_limit_reached" };
    }

    // Coaching tip — stored in state, displayed in sidebar (not posted to ticket)
    const tips   = COACHING_TIPS[personaTag] || COACHING_TIPS.default;
    const tip    = tips[aiReplyCount % tips.length];
    const isLast = (aiReplyCount + 1) >= maxReplies;
    st.currentTip = tip;

    await humanDelay();

    console.log("  Generating reply...");
    const aiReply = await generateAIReply(ticket, comments, persona, requesterUserId);
    console.log("  Generated: \"" + aiReply.substring(0, 80) + "...\"");

    await postAsPersona(ticketId, aiReply, requesterEmail);
    console.log("  Posted as " + requesterEmail);

    // Set ticket to Open so agent sees the new reply
    await zdPut("/tickets/" + ticketId + ".json", { ticket: { status: "open" } });
    console.log("  Ticket set to Open");

    st.lastProcessedCommentId = latestCommentId;
    st.replyCount             = aiReplyCount + 1;
    st.personaTag             = personaTag;

    if (isLast) {
      const freshTicket = await zdGet("/tickets/" + ticketId + ".json");
      await zdPut("/tickets/" + ticketId + ".json", {
        ticket: { status: "solved", tags: [...(freshTicket.ticket.tags || []), "training_complete"] },
      });
      console.log("  Final reply — marked training_complete + solved");
    }

    return { success: true, ticketId, replyCount: st.replyCount, maxReplies, persona: persona.name, postedAs: requesterEmail, completed: isLast };

  } finally {
    st.processing = false;
  }
}

// ═══════════════════════════════════════════════════════════════════
// ROUTES
// ═══════════════════════════════════════════════════════════════════

app.get("/", (req, res) => {
  res.json({ status: "running", service: "AI Training Platform", version: "2.1.0", personaUsers: Object.keys(PERSONA_USER_MAP).length });
});

app.post("/api/reply-request", async (req, res) => {
  const { ticketId, latestCommentId } = req.body;
  console.log("\nReply request — ticket #" + ticketId + ", comment " + latestCommentId);
  if (!ticketId) return res.status(400).json({ error: "Missing ticketId" });
  res.json({ received: true, ticketId, status: "queued" });
  try {
    const result = await handleReplyRequest(ticketId, latestCommentId);
    console.log("  Result:", result);
  } catch (err) {
    console.error("  Error:", err.message);
  }
});

app.post("/api/set-persona", async (req, res) => {
  const { ticketId, persona } = req.body;
  if (!ticketId || !persona) return res.status(400).json({ error: "Missing ticketId or persona" });
  if (!PERSONAS[persona]) return res.status(400).json({ error: "Invalid persona: " + persona });
  try {
    const { ticket } = await zdGet("/tickets/" + ticketId + ".json");
    const cleanTags  = (ticket.tags || []).filter(t => !Object.keys(PERSONAS).includes(t));
    const newTags    = persona === "default" ? cleanTags : [...cleanTags, persona];
    await zdPut("/tickets/" + ticketId + ".json", { ticket: { tags: newTags } });
    const st = getState(ticketId);
    st.personaTag = persona;
    console.log("\nPersona changed — ticket #" + ticketId + " -> " + PERSONAS[persona].emoji + " " + PERSONAS[persona].name);
    res.json({ success: true, ticketId, persona, tags: newTags });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/set-max-replies", async (req, res) => {
  const { ticketId, maxReplies } = req.body;
  if (!ticketId || !maxReplies || maxReplies < 1) return res.status(400).json({ error: "Missing or invalid params" });
  try {
    const { ticket } = await zdGet("/tickets/" + ticketId + ".json");
    const cleanTags  = (ticket.tags || []).filter(t => !t.startsWith("max_replies_"));
    const newTags    = [...cleanTags, "max_replies_" + maxReplies];
    await zdPut("/tickets/" + ticketId + ".json", { ticket: { tags: newTags } });
    const st = getState(ticketId);
    st.maxReplies = maxReplies;
    console.log("\nMax replies changed — ticket #" + ticketId + " -> " + maxReplies);
    res.json({ success: true, ticketId, maxReplies });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/training/overview", async (req, res) => {
  try {
    const data = await zdGet("/tickets.json?tags=" + CONFIG.training.tag + "&sort_by=updated_at&sort_order=desc&per_page=100");
    const tickets = (data.tickets || []).map(t => ({
      id:         t.id,
      subject:    t.subject,
      status:     t.status,
      agentId:    t.assignee_id,
      tags:       t.tags || [],
      persona:    { tag: detectPersonaFromTags(t.tags), ...(PERSONAS[detectPersonaFromTags(t.tags)] || PERSONAS.default) },
      maxReplies: getMaxRepliesFromTags(t.tags),
      replyCount: conversationState.get(t.id) ? conversationState.get(t.id).replyCount : 0,
      completed:  (t.tags || []).includes("training_complete") || t.status === "solved",
      updatedAt:  t.updated_at,
    }));
    res.json({ tickets });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/ticket-state/:ticketId", (req, res) => {
  const st = conversationState.get(parseInt(req.params.ticketId));
  res.json(st || { message: "No state yet" });
});

// ═══════════════════════════════════════════════════════════════════
// START
// ═══════════════════════════════════════════════════════════════════
app.listen(CONFIG.port, () => {
  console.log("\n🚀 AI Training Platform v2.1 running on port " + CONFIG.port);
  console.log("\n📋 Config:");
  console.log("   Zendesk:      " + CONFIG.zendesk.subdomain + ".zendesk.com");
  console.log("   AI User:      " + CONFIG.zendesk.aiCustomerEmail);
  console.log("   OAuth:        " + (CONFIG.zendesk.oauthToken ? "✅ Configured" : "❌ MISSING"));
  console.log("   Tag:          " + CONFIG.training.tag);
  console.log("   Max replies:  " + CONFIG.training.defaultMaxReplies);
  console.log("   Delay:        " + CONFIG.training.minDelaySec + "–" + CONFIG.training.maxDelaySec + "s");
  console.log("   Personas:     " + Object.keys(PERSONA_USER_MAP).length + " users mapped" + (Object.keys(PERSONA_USER_MAP).length === 0 ? " (run create-personas.js to add them)" : ""));
  console.log("\n🔗 Endpoints:");
  console.log("   POST /api/reply-request     <- sidebar calls this");
  console.log("   POST /api/set-persona       <- dashboard calls this");
  console.log("   POST /api/set-max-replies   <- dashboard calls this");
  console.log("   GET  /api/training/overview <- dashboard calls this");
  console.log("\n⏳ Waiting for requests...\n");
});
