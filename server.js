/**
 * Calendly OAuth & Event Scheduling Demo – Fastify server
 */

const path = require("path");
const fetch = (...args) => import("node-fetch").then(({ default: f }) => f(...args));
const fastify = require("fastify")({ logger: true });
const handlebars = require("handlebars");

// In-memory token store (Replace with a persistent store in production)
let storedToken = null;

// Global crash logging
process.on("uncaughtException", (err) => {
  console.error("[FATAL] Uncaught exception:", err);
});

process.on("unhandledRejection", (reason, promise) => {
  console.error("[FATAL] Unhandled rejection:", { reason, promise });
});

// Graceful shutdown handling
process.on("SIGTERM", async () => {
  console.log("[SHUTDOWN] Received SIGTERM signal, shutting down gracefully...");
  try {
    await fastify.close();
    console.log("[SHUTDOWN] Server closed successfully");
    process.exit(0);
  } catch (err) {
    console.error("[SHUTDOWN] Error during shutdown:", err);
    process.exit(1);
  }
});

process.on("SIGINT", async () => {
  console.log("[SHUTDOWN] Received SIGINT signal, shutting down gracefully...");
  try {
    await fastify.close();
    console.log("[SHUTDOWN] Server closed successfully");
    process.exit(0);
  } catch (err) {
    console.error("[SHUTDOWN] Error during shutdown:", err);
    process.exit(1);
  }
});

/* --------------------------------------------------
   Static Assets, Views, and Form Handling
-------------------------------------------------- */
fastify.register(require("@fastify/static"), {
  root: path.join(__dirname, "public"),
  prefix: "/",
});
fastify.register(require("@fastify/formbody"));
fastify.register(require("@fastify/view"), {
  engine: { handlebars },
});

/* --------------------------------------------------
   SEO & Landing Page
-------------------------------------------------- */
const seo = require("./src/seo.json");
if (seo.url === "glitch-default") {
  seo.url = `https://${process.env.PROJECT_DOMAIN}.glitch.me`;
}
fastify.get("/", (req, reply) => {
  const params = { seo };
  return reply.view("/src/pages/index.hbs", params);
});

/* --------------------------------------------------
   OAuth Flow
-------------------------------------------------- */
fastify.get("/auth", (req, reply) => {
  const authorizeUrl = `https://auth.calendly.com/oauth/authorize?response_type=code&client_id=${process.env.CLIENT_ID}&redirect_uri=${process.env.REDIRECT_URI}`;
  reply.redirect(authorizeUrl);
});
async function handleOAuthCallback(req, reply) {
  const { code } = req.query;
  console.log("[OAuth] callback hit, code:", code);
  try {
    const res = await fetch("https://auth.calendly.com/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        grant_type: "authorization_code",
        client_id: process.env.CLIENT_ID,
        client_secret: process.env.CLIENT_SECRET,
        code,
        redirect_uri: process.env.REDIRECT_URI,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(JSON.stringify(data));
    // Store the OAuth access token for subsequent API calls
    storedToken = data.access_token;
    reply.redirect("/dashboard.html");
  } catch (err) {
    console.error("[OAuth] token exchange failed:", err);
    reply.status(500).send({ error: "Token exchange failed" });
  }
}
fastify.get("/callback", handleOAuthCallback);
fastify.get("/oauth/callback", handleOAuthCallback);

/* --------------------------------------------------
   Calendly API Routes
-------------------------------------------------- */

// Health check endpoint for monitoring
fastify.get("/health", async (req, reply) => {
  reply.send({ status: "ok", timestamp: new Date().toISOString() });
});

// Get current user info using the stored token
fastify.get("/me-from-store", async (req, reply) => {
  try {
    if (!storedToken) {
      return reply.status(401).send({ error: "No token stored yet" });
    }
    const res = await fetch("https://api.calendly.com/users/me", {
      headers: { Authorization: `Bearer ${storedToken}` },
    });
    reply.send(await res.json());
  } catch (err) {
    console.error("[Me From Store] error:", err);
    reply.status(500).send({ error: "Failed to fetch user info" });
  }
});

// ✅ UPDATED: List event types with user, organization, and active=true
fastify.get("/list-event-types", async (req, reply) => {
  try {
    if (!storedToken) return reply.status(401).send({ error: "Missing token" });

    const userRes = await fetch("https://api.calendly.com/users/me", {
      headers: { Authorization: `Bearer ${storedToken}` },
    });

    const userData = await userRes.json();
    if (!userRes.ok || !userData.resource) {
      return reply.status(userRes.status).send({ error: "Failed to fetch user info" });
    }

    const userUri = userData.resource.uri;
    const orgUri = userData.resource.current_organization;

    const query = new URLSearchParams({
      user: userUri,
      organization: orgUri,
      active: "true",
    });

    const url = `https://api.calendly.com/event_types?${query.toString()}`;
    const etRes = await fetch(url, {
      headers: { Authorization: `Bearer ${storedToken}` },
    });
    const etData = await etRes.json();
    reply.code(etRes.status).send(etData);
  } catch (err) {
    console.error("[List Event Types] error:", err);
    reply.status(500).send({ error: "Unable to fetch event types" });
  }
});

// Create a new event type
fastify.post("/create-event-type", async (req, reply) => {
  try {
    if (!storedToken) return reply.status(401).send({ error: "Missing token" });
    const response = await fetch("https://api.calendly.com/event_types", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${storedToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(req.body),
    });
    const data = await response.json();
    reply.code(response.status).send(data);
  } catch (err) {
    console.error("[Create Event Type] error:", err);
    reply.status(500).send({ error: "Failed to create event type" });
  }
});

// Update an existing event type (by UUID)
fastify.patch("/update-event-type/:uuid", async (req, reply) => {
  try {
    if (!storedToken) return reply.status(401).send({ error: "Missing token" });
    const response = await fetch(`https://api.calendly.com/event_types/${req.params.uuid}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${storedToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(req.body),
    });
    const data = await response.json();
    reply.code(response.status).send(data);
  } catch (err) {
    console.error("[Update Event Type] error:", err);
    reply.status(500).send({ error: "Failed to update event type" });
  }
});

// Update event availability settings (PATCH to event_type_available_times)
fastify.patch("/update-event-availability", async (req, reply) => {
  try {
    if (!storedToken) return reply.status(401).send({ error: "Missing token" });
    const response = await fetch("https://api.calendly.com/event_type_available_times", {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${storedToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(req.body),
    });
    const data = await response.json();
    reply.code(response.status).send(data);
  } catch (err) {
    console.error("[Update Availability] error:", err);
    reply.status(500).send({ error: "Failed to update availability" });
  }
});

// Fetch connected locations (e.g., Zoom conference details) for the user
fastify.get("/locations", async (req, reply) => {
  try {
    if (!storedToken) return reply.status(401).send({ error: "Missing token" });
    const userUri = req.query.user;
    const res = await fetch(`https://api.calendly.com/locations?user=${encodeURIComponent(userUri)}`, {
      headers: {
        Authorization: `Bearer ${storedToken}`,
        "Content-Type": "application/json",
      },
    });
    const data = await res.json();
    reply.code(res.status).send(data);
  } catch (err) {
    console.error("[Locations] error:", err);
    reply.status(500).send({ error: "Failed to fetch location data" });
  }
});

// List available time slots for a given event type (7-day window)
fastify.get("/available-times", async (req, reply) => {
  try {
    if (!storedToken) return reply.status(401).send({ error: "Missing token" });
    const eventTypeUri = req.query.event_type;
    if (!eventTypeUri) {
      return reply.status(400).send({ error: "Missing required event_type parameter" });
    }
    let start = req.query.start_time;
    let end = req.query.end_time;
    if (!start) start = new Date().toISOString();
    if (!end) {
      const endDate = new Date();
      endDate.setDate(endDate.getDate() + 7);
      end = endDate.toISOString();
    }
    const params = new URLSearchParams({ event_type: eventTypeUri, start_time: start, end_time: end });
    const apiUrl = `https://api.calendly.com/event_type_available_times?${params.toString()}`;
    const atRes = await fetch(apiUrl, {
      headers: { Authorization: `Bearer ${storedToken}` },
    });
    const atData = await atRes.json();
    reply.code(atRes.status).send(atData);
  } catch (err) {
    console.error("[List Available Times] error:", err);
    reply.status(500).send({ error: "Unable to fetch available times" });
  }
});

// Schedule an event (create invitee) via Calendly API
fastify.post("/api/schedule-event", async (req, reply) => {
  if (!storedToken) {
    return reply.status(401).send({ error: "No token stored yet" });
  }
  try {
    if (req.body && req.body.invitee && req.body.invitee.text_reminder_number === "") {
      req.body.invitee.text_reminder_number = null;
    }
    const response = await fetch("https://api.calendly.com/invitees", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${storedToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(req.body),
    });
    const data = await response.json();
    reply.code(response.status).send(data);
  } catch (err) {
    console.error("[Schedule] error:", err);
    reply.status(500).send({ error: "Failed to schedule event" });
  }
});

// ✅ Create a webhook subscription (used by webhook.html)
fastify.post("/create-webhook-subscription", async (req, reply) => {
  try {
    if (!storedToken) return reply.status(401).send({ error: "Missing token" });

    const response = await fetch("https://api.calendly.com/webhook_subscriptions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${storedToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(req.body),
    });

    const data = await response.json();
    reply.code(response.status).send(data);
  } catch (err) {
    console.error("[Create Webhook] error:", err);
    reply.status(500).send({ error: "Failed to create webhook subscription" });
  }
});

/* --------------------------------------------------
   Start Server
-------------------------------------------------- */
const PORT = process.env.PORT || 5000;
fastify.listen({ port: PORT, host: "0.0.0.0" }, (err, address) => {
  if (err) {
    console.error(err);
    process.exit(1);
  }
  console.log(`✅ Server listening on ${address}`);
});