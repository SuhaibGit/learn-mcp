-- 0007 and 0008 added new tables after 0006 revoked TRUNCATE. The owner gets
-- TRUNCATE on tables it creates, so remove it from the new tables too: TRUNCATE
-- bypasses row-level security.
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA sales FROM app_connector;
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA sales FROM CURRENT_USER;
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA staging FROM app_connector;
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA staging FROM CURRENT_USER;
