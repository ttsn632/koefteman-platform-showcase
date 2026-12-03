import { handle } from './notifications.ts'

// NOTIFICATION_FALLBACK_FROM: optional platform sender ("Name <address>") for tenants without
// their own sender address. Not tenant data; leave unset to fail such mails visibly instead.
Deno.serve((req)=>handle(req,{
 supabaseUrl:Deno.env.get('SUPABASE_URL'),
 serviceRoleKey:Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
 resendApiKey:Deno.env.get('RESEND_API_KEY'),
 fallbackFrom:Deno.env.get('NOTIFICATION_FALLBACK_FROM'),
}))
