export function signInPage(): Response {
	const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Sign in - Stockroom Notes</title>
  <style>
    body { font-family: ui-sans-serif, system-ui, sans-serif; max-width: 32rem; margin: 3rem auto; padding: 0 1rem; line-height: 1.4; color: #1f2937; }
    h1 { margin-bottom: 0.25rem; }
    p.hint { color: #4b5563; margin-top: 0; }
    label { display: block; margin-top: 0.75rem; font-weight: 600; }
    input { width: 100%; padding: 0.6rem; margin-top: 0.25rem; border: 1px solid #cbd5e1; border-radius: 0.375rem; box-sizing: border-box; }
    button { margin-top: 1rem; padding: 0.7rem 1rem; border: 0; border-radius: 0.375rem; background: #0f766e; color: white; font-weight: 600; cursor: pointer; width: 100%; }
    button.secondary { background: #475569; }
    .row { display: flex; gap: 0.75rem; }
    .row button { width: 50%; }
    #msg { margin-top: 1rem; min-height: 1.25rem; color: #b91c1c; white-space: pre-wrap; }
    #msg.ok { color: #166534; }
    .small { font-size: 0.9rem; color: #4b5563; margin-top: 1rem; }
    code { background: #f1f5f9; padding: 0.1rem 0.25rem; border-radius: 0.25rem; }
  </style>
</head>
<body>
  <h1>Stockroom Notes</h1>
  <p class="hint">Sign in to connect this MCP server to your AI app. A personal company is created the first time you sign in.</p>
  <form id="form">
    <label for="name">Name (for new accounts)</label>
    <input id="name" name="name" autocomplete="name" placeholder="Your name" />
    <label for="email">Email</label>
    <input id="email" name="email" type="email" autocomplete="email" required />
    <label for="password">Password</label>
    <input id="password" name="password" type="password" autocomplete="current-password" required minlength="8" />
    <div class="row">
      <button type="submit" id="signin">Sign in</button>
      <button type="button" id="signup" class="secondary">Create account</button>
    </div>
  </form>
  <div id="msg" role="status" aria-live="polite"></div>
  <p class="small">This page only continues an MCP sign-in that started from a signed <code>/api/auth/oauth2/authorize</code> request.</p>
  <script>
    const msg = document.getElementById('msg');
    const form = document.getElementById('form');
    const signupBtn = document.getElementById('signup');
    const oauthQuery = window.location.search.startsWith('?') ? window.location.search.slice(1) : '';

    function show(text, ok) {
      msg.textContent = text;
      msg.className = ok ? 'ok' : '';
    }

    async function postJson(url, body) {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      return { res, data };
    }

    async function ensurePersonalOrg() {
      // Find existing orgs.
      const listRes = await fetch('/api/auth/organization/list', { credentials: 'include' });
      const orgs = await listRes.json().catch(() => []);
      const list = Array.isArray(orgs) ? orgs : (orgs?.data ?? []);
      let org = list[0];
      if (!org) {
        // Create a personal company on first sign-in.
        const sessionRes = await fetch('/api/auth/get-session', { credentials: 'include' });
        const session = await sessionRes.json().catch(() => null);
        const user = session?.user ?? session?.data?.user;
        const userId = user?.id || 'user';
        const name = (user?.name || user?.email || 'Personal').slice(0, 40);
        const slug = ('personal-' + String(userId).slice(0, 8)).toLowerCase().replace(/[^a-z0-9-]/g, '-');
        const created = await postJson('/api/auth/organization/create', {
          name: name + "'s Company",
          slug,
          keepCurrentActiveOrganization: false,
        });
        if (!created.res.ok) {
          const err = created.data?.message || created.data?.error?.message || JSON.stringify(created.data);
          throw new Error('Could not create your company: ' + err);
        }
        org = created.data;
      }
      const orgId = org?.id || org?.organization?.id;
      if (orgId) {
        await postJson('/api/auth/organization/set-active', { organizationId: orgId });
      }
      return orgId;
    }

    async function continueOAuth() {
      if (!oauthQuery) {
        show('Signed in. You can now return to your MCP client and try connecting again.', true);
        return;
      }
      await ensurePersonalOrg();
      // Resume the signed OAuth authorize request. The session cookie is now set.
      const authorizeUrl = '/api/auth/oauth2/authorize?' + oauthQuery;
      window.location.assign(authorizeUrl);
    }

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      show('Signing in...');
      const email = document.getElementById('email').value.trim();
      const password = document.getElementById('password').value;
      const { res, data } = await postJson('/api/auth/sign-in/email', { email, password });
      if (!res.ok) {
        show(data?.message || data?.error?.message || 'Sign-in failed. If you do not have an account, use "Create account".');
        return;
      }
      try {
        await continueOAuth();
      } catch (err) {
        show(err instanceof Error ? err.message : String(err));
      }
    });

    signupBtn.addEventListener('click', async () => {
      show('Creating account...');
      const name = document.getElementById('name').value.trim() || document.getElementById('email').value.split('@')[0];
      const email = document.getElementById('email').value.trim();
      const password = document.getElementById('password').value;
      const { res, data } = await postJson('/api/auth/sign-up/email', { name, email, password });
      if (!res.ok) {
        show(data?.message || data?.error?.message || 'Account creation failed.');
        return;
      }
      try {
        await continueOAuth();
      } catch (err) {
        show(err instanceof Error ? err.message : String(err));
      }
    });
  </script>
</body>
</html>`;
	return new Response(html, {
		headers: {
			"content-type": "text/html; charset=utf-8",
			"cache-control": "no-store",
		},
	});
}
export function consentPage(): Response {
	const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Allow access - Stockroom Notes</title>
  <style>
    body { font-family: ui-sans-serif, system-ui, sans-serif; max-width: 36rem; margin: 3rem auto; padding: 0 1rem; line-height: 1.4; color: #1f2937; }
    .card { border: 1px solid #dbe4ee; border-radius: 0.75rem; padding: 1.25rem; background: #f8fafc; }
    h1 { margin-top: 0; margin-bottom: 0.25rem; }
    .muted { color: #4b5563; }
    dl { margin: 1rem 0; }
    dt { font-weight: 700; margin-top: 0.75rem; }
    dd { margin: 0.25rem 0 0 0; word-break: break-word; }
    .actions { display: flex; gap: 0.75rem; margin-top: 1.25rem; }
    button { padding: 0.7rem 1rem; border: 0; border-radius: 0.375rem; font-weight: 600; cursor: pointer; }
    #allow { background: #0f766e; color: white; }
    #deny { background: #e5e7eb; color: #111827; }
    #msg { margin-top: 1rem; min-height: 1.25rem; color: #b91c1c; white-space: pre-wrap; }
    code { background: #eef2f7; padding: 0.1rem 0.25rem; border-radius: 0.25rem; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Allow access?</h1>
    <p class="muted">An MCP client is asking to connect to your Stockroom Notes server. Only continue if you started this sign-in.</p>
    <dl>
      <dt>Client</dt>
      <dd id="client">Loading...</dd>
      <dt>Requested scopes</dt>
      <dd id="scopes"></dd>
      <dt>Redirect</dt>
      <dd id="redirect"></dd>
    </dl>
    <div class="actions">
      <button id="allow">Allow</button>
      <button id="deny" type="button">Deny</button>
    </div>
    <div id="msg" role="status" aria-live="polite"></div>
  </div>
  <script>
    const msg = document.getElementById('msg');
    const params = new URLSearchParams(window.location.search);
    const oauthQuery = window.location.search.startsWith('?') ? window.location.search.slice(1) : '';
    const clientId = params.get('client_id') || '';
    const scope = params.get('scope') || '';
    const redirectUri = params.get('redirect_uri') || '';

    document.getElementById('scopes').textContent = scope || '(none requested)';
    document.getElementById('redirect').textContent = redirectUri || '(missing)';

    function show(text) { msg.textContent = text; }

    async function loadClient() {
      if (!clientId) { document.getElementById('client').textContent = '(missing client_id)'; return; }
      const res = await fetch('/api/auth/oauth2/public-client?client_id=' + encodeURIComponent(clientId), {
        credentials: 'include'
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) {
        document.getElementById('client').textContent = clientId;
        return;
      }
      const name = data.client_name || data.name || clientId;
      const uri = data.client_uri || data.uri || '';
      document.getElementById('client').textContent = uri ? name + ' (' + uri + ')' : name;
    }

    async function submitConsent(accept) {
      show(accept ? 'Allowing...' : 'Denying...');
      const body = { accept, oauth_query: oauthQuery };
      if (accept && scope) body.scope = scope;
      const res = await fetch('/api/auth/oauth2/consent', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        show(data?.message || data?.error_description || data?.error?.message || 'Consent request failed.');
        return;
      }
      if (data.redirect && data.url) {
        window.location.assign(data.url);
        return;
      }
      if (data.uri) {
        window.location.assign(data.uri);
        return;
      }
      show('Unexpected response from consent endpoint.');
    }

    document.getElementById('allow').addEventListener('click', () => submitConsent(true));
    document.getElementById('deny').addEventListener('click', () => submitConsent(false));
    loadClient().catch((err) => show(err instanceof Error ? err.message : String(err)));
  </script>
</body>
</html>`;
	return new Response(html, {
		headers: {
			"content-type": "text/html; charset=utf-8",
			"cache-control": "no-store",
		},
	});
}
