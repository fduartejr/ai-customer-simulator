# AI Customer Simulator: Webhook Server (retired)

**You no longer need this server.** Version 2.0.1 and later of the [AI Customer Simulator](https://www.zendesk.com/marketplace/apps/support/1224074/ai-customer-simulator/) app runs entirely inside Zendesk. Please don't set up new installations from this repository.

The code stays here for reference only and is no longer maintained. It signs in with a Zendesk API token, and [Zendesk is turning off all API tokens on April 30, 2027](https://support.zendesk.com/hc/en-us/articles/10840968198042-Announcing-the-removal-of-API-tokens-as-an-authentication-method-for-API-requests).

## New customers

Install the app from the [Zendesk Marketplace](https://www.zendesk.com/marketplace/apps/support/1224074/ai-customer-simulator/) and add your OpenAI API key in its settings. You don't need a server or a Zendesk API token.

## If you already run this server

1. In Zendesk, go to **Admin Center → Apps and integrations → Zendesk Support apps** and check that AI Customer Simulator is on version 2.0.1 or later.
2. Open the app's settings and add your OpenAI API key.
3. Reply to a training ticket and check that the simulated customer answers.
4. Shut down your server, for example by deleting the Railway project.
5. Delete the Zendesk API token you created for the server, if nothing else uses it.

## Support

Questions or issues: **fernando@cxperiences.com** · [cxperiences.com](https://cxperiences.com)
