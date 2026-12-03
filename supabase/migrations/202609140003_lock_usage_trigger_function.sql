-- Trigger-only function: do not expose it through PostgREST RPC.
revoke all on function public.record_order_usage_event() from public;
revoke all on function public.record_order_usage_event() from anon;
revoke all on function public.record_order_usage_event() from authenticated;
