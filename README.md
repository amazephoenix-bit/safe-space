# SafeSpace MVP

Trust and governance for small teams. This MVP includes Supabase email/password auth, workspaces, public channels, messages, reports, server-side banned word checks, an admin moderation queue, invites, and database-enforced access control.

## Run locally

1. Create a free Supabase project.
2. Copy `.env.example` to `.env.local` and fill in the project URL and publishable (anon) key.
3. In Supabase SQL Editor, run `supabase/migrations/001_safespace.sql`.
4. From this folder run `npm install` and `npm run dev`.
5. Create an account. The first workspace creator becomes admin. Create a workspace, then share an invite link from **Invite members**. The invitee must register with the invited email and open the link.
6. Add detection terms in **ModDesk → Manage words**.

Never put the Supabase service role key in `.env.local` or any browser code. The database security definer functions perform authorized writes; clients cannot directly create audit entries, warnings, reports, or change workspace roles.

## Included flows

- Email/password registration and sign-in.
- Workspace creation (creator is admin), public channel creation, one-time email-bound invites, and invite acceptance.
- Message feed, send operation, and Supabase Realtime updates.
- Case-insensitive banned-word scanning in the database send function; matching messages remain visible and create pending automatic reports.
- Member reports and admin actions: approve, warn, remove.
- Warning strikes and append-only audit records are written in the same moderation transaction.
- RLS protects workspace and private channel content; membership removal is available through the secured `remove_member` function.

## Schema / security notes

Tables and RLS are defined in `supabase/migrations/001_safespace.sql`. Normal users have no direct table write grants for protected data. Database functions check membership/admin status with the caller's JWT identity. Audit rows have an immutable trigger. Do not expose service credentials.

## Known MVP limits

- Private channel creation exists in the database API; the UI currently creates public channels only.
- Member removal and warning counts are supported by the schema/functions but do not yet have a full member management screen.
- Audit page presentation is a compact overview; search and advanced filters are not included.
- The included demo is seeded by using the UI; no sample user credentials are checked into the project.
- Deployment is not performed by this project scaffold. Deploy the Vite app to Vercel and set the same two Vite environment variables there.

## Build

Run `npm run build` to typecheck and create the production bundle in `dist/`.
