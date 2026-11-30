-- One unread notification represents all pending customer messages for a
-- conversation/recipient pair. Keep the newest existing row before adding
-- the partial unique index used as a final concurrency guard.
WITH ranked AS (
  SELECT id,
         row_number() OVER (
           PARTITION BY account_id, user_id, conversation_id
           ORDER BY created_at DESC, id DESC
         ) AS position
  FROM public.notifications
  WHERE type = 'new_message_received' AND read_at IS NULL
)
DELETE FROM public.notifications n
USING ranked r
WHERE n.id = r.id AND r.position > 1;

CREATE UNIQUE INDEX IF NOT EXISTS notifications_one_unread_inbound_per_conversation
  ON public.notifications (account_id, user_id, conversation_id)
  WHERE type = 'new_message_received' AND read_at IS NULL;
