// Ad attribution through the Design Concierge's CRM write.
// Run from the repository root:  node --test server/notify.attribution.test.mjs
// Every network call is replaced by a recorder, so nothing is sent anywhere.
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.CRM_WEBHOOK_API_KEY = "test-key"; // so new contacts take the CRM lead webhook path

const calls = [];
let contactsByEmail = {};      // rows the fake CRM answers with, keyed by lower-case email
let webhookReply = { success: true, contact_id: "contact-new" };
globalThis.fetch = async (url, init = {}) => {
  const method = init.method || "GET";
  const body = init.body ? JSON.parse(init.body) : null;
  calls.push({ url: String(url), method, body });
  const u = String(url);
  const json = (data) => ({ ok: true, status: 200, json: async () => data, text: async () => "" });
  if (u.includes("/rest/v1/contacts?email=ilike.")) return json(contactsByEmail[decodeURIComponent(u.split("email=ilike.")[1].split("&")[0]).toLowerCase()] || []);
  if (u.includes("/rest/v1/contacts?select=id,lead_source,email&phone=")) return json([]);
  if (u.includes("/rest/v1/contacts?id=eq.")) {
    const id = u.split("id=eq.")[1].split("&")[0];
    const row = Object.values(contactsByEmail).flat().find((c) => c.id === id) || null;
    return json(method === "PATCH" ? [] : (row ? [row] : []));
  }
  if (u.includes("/api/leads/webhook")) return json(webhookReply);
  return json([]);
};

const notify = await import("./notify.js");
const ATTR = { utm_source: "fb", utm_medium: "paid", utm_campaign: "winter", utm_term: "t1", utm_content: "c1", fbclid: "FB1", fbp: "FBP1", fbc: "FBC1", anonymous_id: "anon-1", phone: "not-allowed", html: "<b>x</b>" };
const submission = { first_name: "Lead", last_name: "Check", email: "lead@example.com", phone: "2105550100", summary: "s" };
const reset = () => { calls.length = 0; contactsByEmail = {}; };
const one = (part, method) => { const c = calls.filter((x) => x.url.includes(part) && (!method || x.method === method)); assert.equal(c.length, 1, `expected one ${method || ""} call to ${part}, got ${c.length}`); return c[0].body; };
const patchTo = (id) => calls.find((x) => x.method === "PATCH" && x.url.includes(`rest/v1/contacts?id=eq.${id}`))?.body;

test("a new contact carries the campaign values to the CRM lead webhook", async () => {
  reset();
  const id = await notify.writeToCRM({ ...submission, attribution: ATTR }, {});
  assert.equal(id, "contact-new");
  const sent = one("/api/leads/webhook");
  for (const k of ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "fbclid", "fbp", "fbc", "anonymous_id"]) assert.equal(sent[k], ATTR[k], k);
  assert.equal(sent.phone, "2105550100");
  assert.equal("html" in sent, false); assert.equal("not-allowed" in sent, false);
});

test("without campaign values the webhook payload is unchanged", async () => {
  reset();
  await notify.writeToCRM(submission, {});
  const sent = one("/api/leads/webhook");
  assert.deepEqual(Object.keys(sent).sort(), ["email", "first_name", "last_name", "metadata", "phone", "skip_activity", "skip_note", "source"]);
});

test("the direct-write fallback also stores the campaign values", async () => {
  reset();
  // The module reads the key once when it loads, so load a second copy without it
  process.env.CRM_WEBHOOK_API_KEY = "";
  try {
    const withoutWebhook = await import("./notify.js?no-webhook-key=1");
    await withoutWebhook.writeToCRM({ ...submission, attribution: { utm_source: "fb", fbclid: "FB1" } }, {});
  } finally { process.env.CRM_WEBHOOK_API_KEY = "test-key"; }
  const inserted = one("/rest/v1/contacts", "POST");
  assert.equal(inserted.utm_source, "fb"); assert.equal(inserted.fbclid, "FB1"); assert.equal("fbp" in inserted, false);
});

test("an existing contact keeps its own campaign values and only gets the empty ones filled", async () => {
  reset();
  contactsByEmail["lead@example.com"] = [{ id: "c-existing", lead_source: "cost_calc", email: "lead@example.com", utm_source: "google", fbclid: "" }];
  await notify.writeToCRM({ ...submission, attribution: { utm_source: "fb", fbclid: "FB1", fbp: "FBP1" } }, {});
  const patched = patchTo("c-existing");
  assert.ok(patched, "the existing contact is updated");
  assert.equal(patched.utm_source, undefined, "an existing utm_source is not overwritten");
  assert.equal(patched.fbclid, "FB1"); assert.equal(patched.fbp, "FBP1");
});

test("the contact-card step fills the campaign values on an existing contact", async () => {
  reset();
  contactsByEmail["lead@example.com"] = [{ id: "c-existing", lead_source: "cost_calc", email: "lead@example.com" }];
  await notify.writeToCRM({ first_name: "Lead", last_name: "Check", email: "lead@example.com", phone: "2105550100" }, { partial: true, attribution: { utm_source: "fb" } });
  const patched = patchTo("c-existing");
  assert.ok(patched, "the existing contact is updated");
  assert.equal(patched.utm_source, "fb");
  assert.equal("notes" in patched, false, "the contact-card step writes no note");
});

test("the form_submit activity records the campaign values", async () => {
  reset();
  await notify.logFormSubmitActivity("c-1", { productHandle: "the-apex", summary: "s", attribution: { utm_source: "fb", fbclid: "FB1", gclid: "G1" } });
  const activity = one("/rest/v1/activities");
  assert.equal(activity.metadata.utm_source, "fb"); assert.equal(activity.metadata.fbclid, "FB1");
  assert.equal("gclid" in activity.metadata, false, "only the CRM's own fields are recorded");
});
