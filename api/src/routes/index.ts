import { Hono } from "hono";
import { adaptRoute } from "@/lib/http";

import * as accountRoute from "./account/route";
import * as accountApiKeysRoute from "./account/api-keys/route";
import * as accountApiKeyIdRoute from "./account/api-keys/[id]/route";
import * as accountInvitationsRoute from "./account/invitations/route";
import * as accountInvitationIdRoute from "./account/invitations/[id]/route";
import * as accountMembersRoute from "./account/members/route";
import * as accountMemberUserIdRoute from "./account/members/[userId]/route";
import * as accountTransferOwnershipRoute from "./account/transfer-ownership/route";

import * as aiAutoreplyRoute from "./ai/autoreply/[conversationId]/route";
import * as aiConfigRoute from "./ai/config/route";
import * as aiDraftRoute from "./ai/draft/route";
import * as aiKnowledgeReindexRoute from "./ai/knowledge/reindex/route";
import * as aiKnowledgeRoute from "./ai/knowledge/route";
import * as aiKnowledgeIdRoute from "./ai/knowledge/[id]/route";
import * as aiPlaygroundRoute from "./ai/playground/route";
import * as aiTestRoute from "./ai/test/route";
import * as aiUsageRoute from "./ai/usage/route";

import * as automationsCronRoute from "./automations/cron/route";
import * as automationsEngineRoute from "./automations/engine/route";
import * as automationsRoute from "./automations/route";
import * as automationsDuplicateRoute from "./automations/[id]/duplicate/route";
import * as automationsIdRoute from "./automations/[id]/route";

import * as contactsTagsRoute from "./contacts/[id]/tags/route";
import * as dashboardActivityRoute from "./dashboard/activity/route";
import * as dashboardOverviewRoute from "./dashboard/overview/route";

import * as flowsCronRoute from "./flows/cron/route";
import * as flowsTemplatesRoute from "./flows/templates/route";
import * as flowsRoute from "./flows/route";
import * as flowsActivateRoute from "./flows/[id]/activate/route";
import * as flowsRunsRoute from "./flows/[id]/runs/route";
import * as flowsIdRoute from "./flows/[id]/route";

import * as invitationsPeekRoute from "./invitations/[token]/peek/route";
import * as invitationsRedeemRoute from "./invitations/[token]/redeem/route";

import * as quickRepliesRoute from "./quick-replies/route";
import * as quickRepliesIdRoute from "./quick-replies/[id]/route";

import * as v1BroadcastsRoute from "./v1/broadcasts/route";
import * as v1BroadcastIdRoute from "./v1/broadcasts/[id]/route";
import * as v1ContactsRoute from "./v1/contacts/route";
import * as v1ContactIdRoute from "./v1/contacts/[id]/route";
import * as v1ConversationsRoute from "./v1/conversations/route";
import * as v1ConversationIdRoute from "./v1/conversations/[id]/route";
import * as v1ConversationMessagesRoute from "./v1/conversations/[id]/messages/route";
import * as v1MeRoute from "./v1/me/route";
import * as v1MessagesRoute from "./v1/messages/route";
import * as v1WebhooksRoute from "./v1/webhooks/route";
import * as v1WebhookIdRoute from "./v1/webhooks/[id]/route";

import * as whatsappBroadcastRoute from "./whatsapp/broadcast/route";
import * as whatsappBroadcastResumeRoute from "./whatsapp/broadcast/[id]/resume/route";
import * as whatsappConfigVerifyRoute from "./whatsapp/config/verify-registration/route";
import * as whatsappConfigRoute from "./whatsapp/config/route";
import * as whatsappHealthRoute from "./whatsapp/health/route";
import * as whatsappMediaRoute from "./whatsapp/media/[mediaId]/route";
import * as whatsappReactRoute from "./whatsapp/react/route";
import * as whatsappSendRoute from "./whatsapp/send/route";
import * as whatsappTemplatesSubmitRoute from "./whatsapp/templates/submit/route";
import * as whatsappTemplatesSyncRoute from "./whatsapp/templates/sync/route";
import * as whatsappTemplatesIdRoute from "./whatsapp/templates/[id]/route";
import * as whatsappWebhookRoute from "./whatsapp/webhook/route";

import { createAuthRouter } from "./auth";
import { createDataRouter } from "./data";
import { createRealtimeRouter } from "./realtime";
import { createStorageRouter } from "./storage";

export function createApiRouter(): Hono {
  const router = new Hono();

  // Core split-backend endpoints (Auth, Realtime SSE, Storage, Data Gateway)
  router.route("/auth", createAuthRouter());
  router.route("/realtime", createRealtimeRouter());
  router.route("/storage", createStorageRouter());
  router.route("/data", createDataRouter());

  // Account
  router.get("/account", adaptRoute(accountRoute.GET));
  router.patch("/account", adaptRoute(accountRoute.PATCH));
  router.get("/account/api-keys", adaptRoute(accountApiKeysRoute.GET));
  router.post("/account/api-keys", adaptRoute(accountApiKeysRoute.POST));
  router.delete("/account/api-keys/:id", adaptRoute(accountApiKeyIdRoute.DELETE));
  router.get("/account/invitations", adaptRoute(accountInvitationsRoute.GET));
  router.post("/account/invitations", adaptRoute(accountInvitationsRoute.POST));
  router.delete("/account/invitations/:id", adaptRoute(accountInvitationIdRoute.DELETE));
  router.get("/account/members", adaptRoute(accountMembersRoute.GET));
  router.patch("/account/members/:userId", adaptRoute(accountMemberUserIdRoute.PATCH));
  router.delete("/account/members/:userId", adaptRoute(accountMemberUserIdRoute.DELETE));
  router.post("/account/transfer-ownership", adaptRoute(accountTransferOwnershipRoute.POST));

  // AI
  router.post("/ai/autoreply/:conversationId", adaptRoute(aiAutoreplyRoute.POST));
  router.get("/ai/config", adaptRoute(aiConfigRoute.GET));
  router.post("/ai/config", adaptRoute(aiConfigRoute.POST));
  router.delete("/ai/config", adaptRoute(aiConfigRoute.DELETE));
  router.post("/ai/draft", adaptRoute(aiDraftRoute.POST));
  router.post("/ai/knowledge/reindex", adaptRoute(aiKnowledgeReindexRoute.POST));
  router.get("/ai/knowledge", adaptRoute(aiKnowledgeRoute.GET));
  router.post("/ai/knowledge", adaptRoute(aiKnowledgeRoute.POST));
  router.get("/ai/knowledge/:id", adaptRoute(aiKnowledgeIdRoute.GET));
  router.patch("/ai/knowledge/:id", adaptRoute(aiKnowledgeIdRoute.PATCH));
  router.delete("/ai/knowledge/:id", adaptRoute(aiKnowledgeIdRoute.DELETE));
  router.post("/ai/playground", adaptRoute(aiPlaygroundRoute.POST));
  router.post("/ai/test", adaptRoute(aiTestRoute.POST));
  router.get("/ai/usage", adaptRoute(aiUsageRoute.GET));

  // Automations (static paths before :id)
  router.get("/automations/cron", adaptRoute(automationsCronRoute.GET));
  router.post("/automations/engine", adaptRoute(automationsEngineRoute.POST));
  router.get("/automations", adaptRoute(automationsRoute.GET));
  router.post("/automations", adaptRoute(automationsRoute.POST));
  router.post("/automations/:id/duplicate", adaptRoute(automationsDuplicateRoute.POST));
  router.get("/automations/:id", adaptRoute(automationsIdRoute.GET));
  router.patch("/automations/:id", adaptRoute(automationsIdRoute.PATCH));
  router.delete("/automations/:id", adaptRoute(automationsIdRoute.DELETE));

  // Contacts
  router.post("/contacts/:id/tags", adaptRoute(contactsTagsRoute.POST));
  router.delete("/contacts/:id/tags", adaptRoute(contactsTagsRoute.DELETE));

  // Dashboard
  router.get("/dashboard/activity", adaptRoute(dashboardActivityRoute.GET));
  router.get("/dashboard/overview", adaptRoute(dashboardOverviewRoute.GET));

  // Flows (static paths before :id)
  router.get("/flows/cron", adaptRoute(flowsCronRoute.GET));
  router.get("/flows/templates", adaptRoute(flowsTemplatesRoute.GET));
  router.get("/flows", adaptRoute(flowsRoute.GET));
  router.post("/flows", adaptRoute(flowsRoute.POST));
  router.post("/flows/:id/activate", adaptRoute(flowsActivateRoute.POST));
  router.get("/flows/:id/runs", adaptRoute(flowsRunsRoute.GET));
  router.get("/flows/:id", adaptRoute(flowsIdRoute.GET));
  router.put("/flows/:id", adaptRoute(flowsIdRoute.PUT));
  router.delete("/flows/:id", adaptRoute(flowsIdRoute.DELETE));

  // Invitations
  router.get("/invitations/:token/peek", adaptRoute(invitationsPeekRoute.GET));
  router.post("/invitations/:token/redeem", adaptRoute(invitationsRedeemRoute.POST));

  // Quick Replies
  router.get("/quick-replies", adaptRoute(quickRepliesRoute.GET));
  router.post("/quick-replies", adaptRoute(quickRepliesRoute.POST));
  router.patch("/quick-replies/:id", adaptRoute(quickRepliesIdRoute.PATCH));
  router.delete("/quick-replies/:id", adaptRoute(quickRepliesIdRoute.DELETE));

  // Public API v1
  router.post("/v1/broadcasts", adaptRoute(v1BroadcastsRoute.POST));
  router.get("/v1/broadcasts/:id", adaptRoute(v1BroadcastIdRoute.GET));
  router.get("/v1/contacts", adaptRoute(v1ContactsRoute.GET));
  router.post("/v1/contacts", adaptRoute(v1ContactsRoute.POST));
  router.get("/v1/contacts/:id", adaptRoute(v1ContactIdRoute.GET));
  router.patch("/v1/contacts/:id", adaptRoute(v1ContactIdRoute.PATCH));
  router.get("/v1/conversations", adaptRoute(v1ConversationsRoute.GET));
  router.get("/v1/conversations/:id/messages", adaptRoute(v1ConversationMessagesRoute.GET));
  router.get("/v1/conversations/:id", adaptRoute(v1ConversationIdRoute.GET));
  router.get("/v1/me", adaptRoute(v1MeRoute.GET));
  router.post("/v1/messages", adaptRoute(v1MessagesRoute.POST));
  router.get("/v1/webhooks", adaptRoute(v1WebhooksRoute.GET));
  router.post("/v1/webhooks", adaptRoute(v1WebhooksRoute.POST));
  router.get("/v1/webhooks/:id", adaptRoute(v1WebhookIdRoute.GET));
  router.patch("/v1/webhooks/:id", adaptRoute(v1WebhookIdRoute.PATCH));
  router.delete("/v1/webhooks/:id", adaptRoute(v1WebhookIdRoute.DELETE));

  // WhatsApp
  router.post("/whatsapp/broadcast", adaptRoute(whatsappBroadcastRoute.POST));
  router.post("/whatsapp/broadcast/:id/resume", adaptRoute(whatsappBroadcastResumeRoute.POST));
  router.get("/whatsapp/config/verify-registration", adaptRoute(whatsappConfigVerifyRoute.GET));
  router.get("/whatsapp/config", adaptRoute(whatsappConfigRoute.GET));
  router.post("/whatsapp/config", adaptRoute(whatsappConfigRoute.POST));
  router.delete("/whatsapp/config", adaptRoute(whatsappConfigRoute.DELETE));
  router.get("/whatsapp/health", adaptRoute(whatsappHealthRoute.GET));
  router.get("/whatsapp/media/:mediaId", adaptRoute(whatsappMediaRoute.GET));
  router.post("/whatsapp/react", adaptRoute(whatsappReactRoute.POST));
  router.post("/whatsapp/send", adaptRoute(whatsappSendRoute.POST));
  router.post("/whatsapp/templates/submit", adaptRoute(whatsappTemplatesSubmitRoute.POST));
  router.post("/whatsapp/templates/sync", adaptRoute(whatsappTemplatesSyncRoute.POST));
  router.patch("/whatsapp/templates/:id", adaptRoute(whatsappTemplatesIdRoute.PATCH));
  router.delete("/whatsapp/templates/:id", adaptRoute(whatsappTemplatesIdRoute.DELETE));
  router.get("/whatsapp/webhook", adaptRoute(whatsappWebhookRoute.GET));
  router.post("/whatsapp/webhook", adaptRoute(whatsappWebhookRoute.POST));

  return router;
}
