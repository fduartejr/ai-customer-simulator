// ═══════════════════════════════════════════════════════════════════
// create-personas.js
// Run once from D:\ai-training-platform\webhook\
// node create-personas.js
//
// Creates all 12 Ticket Generator persona users in Zendesk.
// Sets suspended=true so no email delivery errors occur.
// Outputs PERSONA_USER_MAP for your .env file.
// ═══════════════════════════════════════════════════════════════════
require("dotenv").config();

const SUBDOMAIN = process.env.ZENDESK_SUBDOMAIN;
const EMAIL     = process.env.ZENDESK_ADMIN_EMAIL;
const TOKEN     = process.env.ZENDESK_API_TOKEN;
const AUTH      = "Basic " + Buffer.from(EMAIL + "/token:" + TOKEN).toString("base64");

const PERSONAS = [
  { name: "Sarah Chen",      email: "sarah.chen@techcorp.example.com",       role: "Support Operations Manager"  },
  { name: "Marcus Johnson",  email: "m.johnson@cloudservices.example.com",   role: "VP of Customer Experience"   },
  { name: "Priya Patel",     email: "priya@startupfast.example.com",         role: "Head of Support"             },
  { name: "James O'Brien",   email: "jobrien@enterprise.example.com",        role: "Director of IT"              },
  { name: "Emily Rodriguez", email: "emily.r@saasplatform.example.com",      role: "Support Team Lead"           },
  { name: "David Kim",       email: "dkim@globaltech.example.com",           role: "Customer Success Manager"    },
  { name: "Lisa Thompson",   email: "l.thompson@midmarket.example.com",      role: "Support Operations Analyst"  },
  { name: "Alex Nakamura",   email: "alex.n@digitalfirst.example.com",       role: "CX Director"                 },
  { name: "Rachel Foster",   email: "rfoster@consultinggroup.example.com",   role: "Zendesk Consultant"          },
  { name: "Tom Williams",    email: "twilliams@ecomshop.example.com",        role: "Support Manager"             },
  { name: "Nina Kowalski",   email: "nina.k@fintech.example.com",            role: "Compliance & Support Lead"   },
  { name: "Chris Martinez",  email: "cmartinez@healthtech.example.com",      role: "Support Engineer"            },
];

async function createOrFind(persona) {
  // Try to create
  const res = await fetch("https://" + SUBDOMAIN + ".zendesk.com/api/v2/users.json", {
    method:  "POST",
    headers: { "Authorization": AUTH, "Content-Type": "application/json" },
    body: JSON.stringify({
      user: {
        name:      persona.name,
        email:     persona.email,
        role:      "end-user",
        verified:  true,
        suspended: true,   // no email notifications = no 500 errors
        details:   persona.role,
        notes:     "AI Training Persona",
      }
    }),
  });

  const data = await res.json();

  if (data.user) {
    console.log("  CREATED  " + data.user.name + "  id:" + data.user.id);
    return { ...persona, id: data.user.id };
  }

  // Already exists — search by email
  const s = await fetch(
    "https://" + SUBDOMAIN + ".zendesk.com/api/v2/users/search.json?query=" + encodeURIComponent(persona.email),
    { headers: { "Authorization": AUTH } }
  );
  const sd = await s.json();
  if (sd.users && sd.users[0]) {
    console.log("  EXISTS   " + persona.name + "  id:" + sd.users[0].id);
    // Make sure they're suspended to prevent email errors
    await fetch("https://" + SUBDOMAIN + ".zendesk.com/api/v2/users/" + sd.users[0].id + ".json", {
      method:  "PUT",
      headers: { "Authorization": AUTH, "Content-Type": "application/json" },
      body: JSON.stringify({ user: { suspended: true } }),
    });
    return { ...persona, id: sd.users[0].id };
  }

  console.error("  FAILED   " + persona.name, JSON.stringify(data).substring(0, 120));
  return null;
}

async function main() {
  console.log("\nCreating persona users in " + SUBDOMAIN + ".zendesk.com...\n");

  const results = [];
  for (const p of PERSONAS) {
    const r = await createOrFind(p);
    if (r) results.push(r);
    await new Promise(res => setTimeout(res, 400)); // rate limit
  }

  console.log("\n" + results.length + "/" + PERSONAS.length + " users ready\n");

  // Build the email→id map
  const map = {};
  results.forEach(r => { map[r.email] = r.id; });

  console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
  console.log("Add this line to your .env file:");
  console.log("");
  console.log("PERSONA_USER_MAP=" + JSON.stringify(JSON.stringify(map)));
  console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n");
}

main().catch(console.error);
