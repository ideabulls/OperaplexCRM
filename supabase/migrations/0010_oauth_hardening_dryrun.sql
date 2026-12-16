-- OperaplexCRM: read-only preview for 0010_oauth_hardening.sql. Changes
-- nothing. Lists every registered AI app, its return addresses, and whether
-- it will count as trusted after 0010. Your live Claude connection should
-- show "yes" (its address is https://claude.ai/api/mcp/auth_callback).
-- An app showing "no" keeps its existing connection (refresh still works),
-- but cannot be connected again until its address is trusted.

select c.name                                    as app,
       array_to_string(c.redirect_uris, '  ')    as return_addresses,
       case when c.redirect_uris <@ array['https://claude.ai/api/mcp/auth_callback',
                                          'https://claude.com/api/mcp/auth_callback']
            then 'yes' else 'no' end              as trusted_after_0010,
       (select count(*) from ai_connections k where k.client_id = c.id and k.revoked_at is null) as active_connections,
       c.created_at
  from ai_clients c
 order by active_connections desc, c.created_at desc;
