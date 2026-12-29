// Safe guard: if critical JWT secrets missing, warn but allow server to start
if (!process.env.JWT_ACCESS_SECRET && !process.env.JWT_SECRET) {
  console.warn('[startup] JWT_ACCESS_SECRET not set (and no legacy JWT_SECRET); access-token auth features may fail.');
}
if (!process.env.JWT_REFRESH_SECRET && !process.env.JWT_SECRET) {
  console.warn('[startup] JWT_REFRESH_SECRET not set (and no legacy JWT_SECRET); refresh-token auth features may fail.');
}
const express = require('express');
const router = express.Router();
const User = require('../models/user');
const Project = require('../models/project');
const crypto = require('crypto');
const PasswordReset = require('../models/passwordReset');
const { sendResetEmail } = require('../utils/mailer');
const { rateLimit } = require('../middleware/rateLimit');
const { requireObjectIdParam } = require('../middleware/validate');
const { auth } = require('../middleware/auth');
const { requireNotDisabled } = require('../middleware/killSwitch');
const { parseCookies } = require('../utils/cookies');
const { signAccessToken, signRefreshToken, verifyRefreshToken, verifyAccessToken, verifyOfflineGrant } = require('../utils/jwt');
const { userMatchesTeamMember } = require('../utils/projectMembership');
const { DEMO_USER_EMAIL, seedDemoProject } = require('../utils/demoProject');
const APP_URL = process.env.APP_URL || 'http://localhost:5173';

const loginLimiter = rateLimit({ windowMs: 60_000, max: 20, keyPrefix: 'login' })
const registerLimiter = rateLimit({ windowMs: 60_000, max: 10, keyPrefix: 'register' })
const passwordResetLimiter = rateLimit({ windowMs: 10 * 60_000, max: 10, keyPrefix: 'pwreset' })
const changePasswordLimiter = rateLimit({ windowMs: 10 * 60_000, max: 10, keyPrefix: 'change-password' })

function normalizeShortString(value, { maxLen = 256 } = {}) {
  if (value === undefined || value === null) return null
  const s = String(value).trim()
  if (!s) return null
  if (s.length > maxLen) return null
  return s
}

function normalizePasswordResetToken(value) {
  const s = normalizeShortString(value, { maxLen: 128 })
  if (!s) return null
  // tokens are generated via `crypto.randomBytes(32).toString('hex')` (64 hex chars)
  if (!/^[a-f0-9]{64}$/i.test(s)) return null
  return s.toLowerCase()
}

// Refresh token cookie name:
// - In production, use a __Host- cookie (requires Secure + Path=/ and no Domain)
// - In local dev (often HTTP), avoid __Host- prefix because modern user agents may reject
//   non-Secure __Host- cookies, breaking refresh in dev.
const REFRESH_COOKIE_NAME = isProd() ? '__Host-rt' : 'rt';

function isProd() {
  return String(process.env.NODE_ENV || '').toLowerCase() === 'production';
}

function refreshCookieOptions() {
  return {
    httpOnly: true,
    // In production deployments where the frontend and API are on different origins,
    // SameSite must be 'none' for cookies to be sent with XHR/fetch (withCredentials).
    // Keep 'lax' for local dev to avoid requiring HTTPS.
    sameSite: isProd() ? 'none' : 'lax',
    path: '/',
    secure: isProd(),
  };
}

function setRefreshCookie(res, token) {
  res.cookie(REFRESH_COOKIE_NAME, token, refreshCookieOptions());
}

function clearRefreshCookie(res) {
  res.clearCookie(REFRESH_COOKIE_NAME, refreshCookieOptions());
}

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function newRefreshId() {
  return crypto.randomBytes(32).toString('hex');
}

// Refresh sessions are capped so a runaway device can't fill a user doc
// indefinitely. 30-day TTL mirrors the JWT refresh-token lifetime.
const MAX_REFRESH_SESSIONS = 10
const REFRESH_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000

// Append a new refresh-session entry to a user doc. Prunes expired entries
// and caps the list. Clears the legacy single-slot fields so we don't keep
// two sources of truth once a user has moved to the array model.
function addRefreshSession(user, refreshId, userAgent) {
  if (!Array.isArray(user.refreshTokens)) user.refreshTokens = []
  const cutoff = Date.now() - REFRESH_SESSION_TTL_MS
  user.refreshTokens = user.refreshTokens
    .filter((t) => t && t.hash && t.issuedAt && new Date(t.issuedAt).getTime() >= cutoff)
    .slice(-(MAX_REFRESH_SESSIONS - 1))
  user.refreshTokens.push({
    hash: sha256Hex(refreshId),
    issuedAt: new Date(),
    lastUsedAt: new Date(),
    userAgent: String(userAgent || '').slice(0, 300),
  })
  user.refreshTokenIdHash = null
  user.refreshTokenIssuedAt = null
}

function teamRole(project, user) {
  const team = project && Array.isArray(project.team) ? project.team : []
  const member = team.find((m) => userMatchesTeamMember(m, user))
  return member && member.role ? String(member.role) : undefined
}

// Helper: hydrate user.projects from the Projects collection (avoid stale embedded fields)
async function hydrateUserProjects(userObj) {
  try {
    const projects = Array.isArray(userObj.projects) ? userObj.projects : []
    const ids = projects
      .map((p) => (typeof p === 'string' ? p : (p && (p._id || p.id))))
      .filter(Boolean)
      .map(String)
    if (!ids.length) { userObj.projects = []; return userObj }
    const uniqueIds = Array.from(new Set(ids))
    const found = await Project.find({ _id: { $in: uniqueIds } }).lean()
    const map = {}
    for (const pr of found) { map[String(pr._id)] = pr }
    userObj.projects = projects.map((p) => {
      const pid = String(typeof p === 'string' ? p : (p && (p._id || p.id)))
      const role = (typeof p === 'object' && p && p.role) ? p.role : undefined
      const isDefault = Boolean(typeof p === 'object' && p && p.default)
      const proj = map[pid] || null
      // Return a flattened, backward-compatible shape while sourcing fields from the canonical project
      return {
        _id: pid,
        name: proj ? proj.name : (typeof p === 'object' && p ? p.name : undefined),
        client: proj ? proj.client : (typeof p === 'object' && p ? p.client : undefined),
        location: proj ? proj.location : (typeof p === 'object' && p ? p.location : undefined),
        project_type: proj ? proj.project_type : (typeof p === 'object' && p ? p.project_type : undefined),
        status: proj ? proj.status : (typeof p === 'object' && p ? p.status : undefined),
        description: proj ? proj.description : (typeof p === 'object' && p ? p.description : undefined),
        subscriptionTier: proj ? proj.subscriptionTier : (typeof p === 'object' && p ? p.subscriptionTier : undefined),
        subscriptionFeatures: proj ? proj.subscriptionFeatures : (typeof p === 'object' && p ? p.subscriptionFeatures : undefined),
        stripePriceId: proj ? proj.stripePriceId : (typeof p === 'object' && p ? p.stripePriceId : undefined),
        // Expose only non-secret AI flags used for gating UI
        ai: proj && proj.ai ? { enabled: !!proj.ai.enabled, provider: proj.ai.provider, model: proj.ai.model, hasKey: !!proj.ai.hasKey } : (typeof p === 'object' && p ? p.ai : undefined),
        role: role || 'user',
        // What they are on this project's team; `role` above is an account label.
        teamRole: teamRole(proj, userObj),
        default: isDefault,
      }
    })
    return userObj
  } catch (e) {
    // On failure, at least normalize to an array of {_id, role, default}
    const projects = Array.isArray(userObj.projects) ? userObj.projects : []
    userObj.projects = projects.map((p) => ({ _id: String(typeof p === 'string' ? p : (p && (p._id || p.id))), role: (p && p.role) || 'user', default: Boolean(p && p.default) }))
    return userObj
  }
}

// Register a new user
	router.post('/register', registerLimiter, async (req, res) => {
  // Accepts: firstName, lastName, company, email, password, role, projects[]
  try {
    const email = String(req.body && req.body.email || '').trim().toLowerCase()
    if (!email) return res.status(400).send({ error: 'email is required' })
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).send({ error: 'Invalid email' })

    const firstName = String(req.body && req.body.firstName || '').trim()
    const lastName = String(req.body && req.body.lastName || '').trim()
    const company = String(req.body && req.body.company || '').trim()
    const password = String(req.body && req.body.password || '')
    if (!firstName) return res.status(400).send({ error: 'firstName is required' })
    if (!lastName) return res.status(400).send({ error: 'lastName is required' })
    if (!company) return res.status(400).send({ error: 'company is required' })
    if (!password) return res.status(400).send({ error: 'password is required' })
    if (password.length < 8) return res.status(400).send({ error: 'password must be at least 8 characters' })

    // Check if user already exists
    const existing = await User.findOne({ email });
    if (existing) {
      return res.status(400).send({ error: 'Email already registered.' });
    }

    // Build user object
    const user = new User({
      avatar: req.body.avatar || '',
      firstName,
      lastName,
      email,
      verifiedEmail: '',
      password, // Will be hashed by pre-save hook
      // Security: never allow self-registration to set role or projects
      role: 'user',
      projects: [],
      contact: {
        company,
        phone: req.body.phone || '',
        address: {
          street: req.body.street || '',
          city: req.body.city || '',
          state: req.body.state || '',
          zip: req.body.zip || '',
          country: req.body.country || '',
          taxId: req.body.taxId || '',
        },
        bio: req.body.bio || '',
        avatar: req.body.avatar || '',
      },
      social_media: {
        linkedin: req.body.linkedin || '',
        x: req.body.x || '',
        facebook: req.body.facebook || '',
        instagram: req.body.instagram || '',
        youtube: req.body.youtube || '',
        github: req.body.github || '',
        telegram: req.body.telegram || '',
        website: req.body.website || '',
      },
    });

    // Ensure incoming projects are stored minimally to avoid duplication
    if (Array.isArray(user.projects)) {
      user.projects = user.projects.map((p) => {
        const pid = String(typeof p === 'string' ? p : (p && (p._id || p.id)))
        const role = (typeof p === 'object' && p && p.role) ? p.role : 'user'
        const isDefault = Boolean(typeof p === 'object' && p && p.default)
        return { _id: pid, role, default: isDefault }
      })
    }
    await user.save();
    // Issue refresh cookie + access token
    const refreshId = newRefreshId();
    addRefreshSession(user, refreshId, req.get('User-Agent'));
    await user.save();
    const accessToken = signAccessToken({ userId: user._id, tokenVersion: user.tokenVersion || 0 });
    const refreshToken = signRefreshToken({ userId: user._id, refreshId });
    setRefreshCookie(res, refreshToken);
    // Remove password from response
  const userObj = user.toObject();
    delete userObj.password;
  // Hydrate projects with live data
  const hydrated = await hydrateUserProjects(userObj)
  res.status(201).send({ user: hydrated, accessToken });

  } catch (error) {
    res.status(400).send({ error: error.message || error });
  }
});
// ...existing code...

// Login a user
router.post('/login', loginLimiter, async (req, res) => {
  let step = 'start'
  try {
    step = 'normalize-input'
    const email = String(req.body && req.body.email || '').trim().toLowerCase()
    const password = String(req.body && req.body.password || '')
    if (!email || !password) return res.status(400).send({ error: 'email and password are required' })

    step = 'find-user'
    const user = await User.findOne({ email });
    step = 'compare-password'
    if (!user || !(await user.comparePassword(req.body.password))) {
      return res.status(400).send({ error: 'Invalid login credentials' });
    }

    step = 'serialize-user'
    const userDoc = user.toObject({ getters: true });

    step = 'issue-refresh-id'
    const refreshId = newRefreshId();
    addRefreshSession(user, refreshId, req.get('User-Agent'));

    step = 'persist-refresh-state'
    await user.save();

    step = 'sign-access-token'
    const accessToken = signAccessToken({ userId: user._id, tokenVersion: user.tokenVersion || 0 });

    step = 'sign-refresh-token'
    const refreshToken = signRefreshToken({ userId: user._id, refreshId });

    step = 'set-refresh-cookie'
    setRefreshCookie(res, refreshToken);

    step = 'remove-password'
    delete userDoc.password; // Remove password from response

    step = 'hydrate-projects'
    const hydrated = await hydrateUserProjects(userDoc)

    step = 'send-response'
    res.send({ user: hydrated, accessToken });
  } catch (error) {
    console.error('[users.login] error', {
      step,
      message: error && error.message ? String(error.message) : String(error),
      stack: error && error.stack ? String(error.stack) : undefined,
    })
    res.status(500).send({
      error: 'Login failed',
      code: 'LOGIN_FAILED',
      step,
    });
  }
});

// Public sign-in for the shared self-serve demo account. Issues tokens for the
// designated demo user only (no password required) and lazily seeds the demo
// project on first use. See utils/demoProject.js and routes/demo.js.
router.post('/demo-login', loginLimiter, async (req, res) => {
  try {
    let user = await User.findOne({ email: DEMO_USER_EMAIL });
    if (!user) {
      // First-ever demo login: build the demo user + project on the fly.
      try { await seedDemoProject(); } catch (e) { console.error('[users.demo-login] seed failed', e && (e.message || e)); }
      user = await User.findOne({ email: DEMO_USER_EMAIL });
    }
    if (!user) return res.status(503).send({ error: 'Demo not available' });

    const userDoc = user.toObject({ getters: true });
    const refreshId = newRefreshId();
    addRefreshSession(user, refreshId, req.get('User-Agent'));
    await user.save();
    const accessToken = signAccessToken({ userId: user._id, tokenVersion: user.tokenVersion || 0 });
    const refreshToken = signRefreshToken({ userId: user._id, refreshId });
    setRefreshCookie(res, refreshToken);
    delete userDoc.password;
    const hydrated = await hydrateUserProjects(userDoc);
    return res.send({ user: hydrated, accessToken });
  } catch (error) {
    console.error('[users.demo-login] error', error && (error.message || error));
    return res.status(500).send({ error: 'Demo login failed' });
  }
});

// Rotate refresh cookie + issue new access token (requires refresh cookie)
router.post('/refresh', async (req, res) => {
  try {
    const cookies = parseCookies(req.headers && req.headers.cookie);
    const raw = cookies[REFRESH_COOKIE_NAME] || null;
    if (!raw) {
      clearRefreshCookie(res);
      // Logged-out state: treat as a no-op rather than an error.
      // This endpoint is called during SPA bootstrap; returning 204 avoids noisy
      // console/network errors while still indicating "no session".
      return res.status(204).send();
    }

    let decoded;
    try {
      decoded = verifyRefreshToken(String(raw));
    } catch (e) {
      clearRefreshCookie(res);
      return res.status(204).send();
    }

    const userId = decoded && (decoded.sub || decoded._id || decoded.userId || decoded.id);
    const rid = decoded && decoded.rid;
    if (!userId || !rid) {
      clearRefreshCookie(res);
      return res.status(204).send();
    }

    const u = await User.findById(userId);
    if (!u) {
      clearRefreshCookie(res);
      return res.status(204).send();
    }

    const hash = sha256Hex(rid);
    const now = Date.now();

    // Prune expired sessions before matching — keeps lookups bounded even if
    // a user never logs out.
    if (Array.isArray(u.refreshTokens) && u.refreshTokens.length) {
      const cutoff = now - REFRESH_SESSION_TTL_MS;
      const kept = u.refreshTokens.filter((t) => t && t.hash && t.issuedAt && new Date(t.issuedAt).getTime() >= cutoff);
      if (kept.length !== u.refreshTokens.length) {
        u.refreshTokens = kept;
      }
    }

    let entry = Array.isArray(u.refreshTokens) ? u.refreshTokens.find((t) => t && t.hash === hash) : null;

    // Migration fallback: pre-upgrade sessions still live in the single-slot
    // fields. On first refresh we copy them into the array and clear the legacy
    // fields so they can't be matched twice.
    if (!entry && u.refreshTokenIdHash && u.refreshTokenIdHash === hash) {
      const issued = u.refreshTokenIssuedAt || new Date();
      if (!Array.isArray(u.refreshTokens)) u.refreshTokens = [];
      u.refreshTokens.push({
        hash,
        issuedAt: issued,
        lastUsedAt: new Date(),
        userAgent: String(req.get('User-Agent') || '').slice(0, 300),
      });
      u.refreshTokenIdHash = null;
      u.refreshTokenIssuedAt = null;
      entry = u.refreshTokens[u.refreshTokens.length - 1];
    } else if (entry) {
      entry.lastUsedAt = new Date();
      u.markModified('refreshTokens');
    }

    if (!entry) {
      // Persist any pruning we did above even when the specific session is gone.
      try { await u.save(); } catch (e) { /* ignore */ }
      clearRefreshCookie(res);
      return res.status(204).send();
    }

    await u.save();

    // Do not rotate the refresh cookie — rotation causes a multi-tab race
    // condition where a second tab sending the old cookie invalidates the first
    // tab's session. The cookie carries its own 30-day JWT TTL and sessions are
    // pruned from refreshTokens on logout / TTL.
    const accessToken = signAccessToken({ userId: u._id, tokenVersion: u.tokenVersion || 0 });
    return res.status(200).send({ accessToken });
  } catch (e) {
    console.error('[users.refresh] error', e && (e.stack || e.message || e))
    return res.status(400).send({ error: 'Refresh failed' })
  }
})

// Redeem an offline grant for a fresh access token (offline Phase 1, decision
// D1). A device that went offline may have an expired access token; rather than
// forcing a full re-login on reconnect, it presents the still-valid offline
// grant captured at checkout. The grant is honored only while its checkout lock
// is still active (same grantId/user/device) and the user's tokenVersion is
// unchanged — so checking in, a new checkout, or "log out everywhere" all
// revoke it.
router.post('/offline-grant/redeem', requireNotDisabled('offline_sync'), async (req, res) => {
  try {
    const raw = String(
      (req.body && req.body.grant) || (req.header('Authorization') || '').replace('Bearer ', '')
    ).trim()
    if (!raw) return res.status(400).send({ error: 'grant is required', code: 'GRANT_REQUIRED' })

    let decoded
    try {
      decoded = verifyOfflineGrant(raw)
    } catch (e) {
      return res.status(401).send({ error: 'Invalid or expired grant', code: 'GRANT_INVALID' })
    }

    const project = await Project.findById(decoded.pid).select('offlineCheckout').lean()
    const lock = project && project.offlineCheckout
    const matches = lock
      && String(lock.grantId || '') === String(decoded.jti)
      && String(lock.userId || '') === String(decoded.sub)
      && String(lock.deviceId || '') === String(decoded.did)
    if (!matches) {
      return res.status(401).send({ error: 'Grant has been revoked', code: 'GRANT_REVOKED' })
    }
    if (lock.expiresAt && new Date(lock.expiresAt).getTime() < Date.now()) {
      return res.status(401).send({ error: 'Grant has expired', code: 'GRANT_EXPIRED' })
    }

    const user = await User.findById(decoded.sub)
    if (!user) return res.status(401).send({ error: 'User not found', code: 'GRANT_INVALID' })
    if (Number(user.tokenVersion || 0) !== Number(decoded.tv || 0)) {
      return res.status(401).send({ error: 'Session was revoked', code: 'TOKEN_VERSION_MISMATCH' })
    }

    const accessToken = signAccessToken({ userId: user._id, tokenVersion: user.tokenVersion || 0 })
    const userDoc = user.toObject({ getters: true })
    delete userDoc.password
    const hydrated = await hydrateUserProjects(userDoc)
    return res.send({ accessToken, user: hydrated })
  } catch (error) {
    console.error('[users.offline-grant.redeem] error', error && (error.message || error))
    return res.status(500).send({ error: 'Grant redemption failed' })
  }
})

// Logout: clear refresh cookie and invalidate stored refresh id hash
router.post('/logout', async (req, res) => {
  try {
    // Prefer refresh cookie identification; fall back to Authorization if provided.
    const cookies = parseCookies(req.headers && req.headers.cookie);
    const rawRefresh = cookies[REFRESH_COOKIE_NAME] || null;

    // Logout only revokes THIS session. Other tabs/devices keep working until
    // they hit their own logout, TTL, or a password change. If we can identify
    // the session via the refresh cookie we pull just that entry from the
    // array. The access-token fallback only lets us identify the user, not
    // which session — in that case we clear nothing server-side and let the
    // stale entry age out naturally (30-day TTL).
    let userId = null;
    let sessionHash = null;
    if (rawRefresh) {
      try {
        const decoded = verifyRefreshToken(String(rawRefresh));
        userId = decoded && (decoded.sub || decoded._id || decoded.userId || decoded.id);
        if (decoded && decoded.rid) sessionHash = sha256Hex(decoded.rid);
      } catch (e) {
        // ignore; we'll still clear cookie
      }
    }

    if (!userId) {
      const authz = req.header('Authorization') || '';
      const token = authz.replace('Bearer ', '').trim();
      if (token) {
        try {
          const decoded = verifyAccessToken(token);
          userId = decoded && (decoded._id || decoded.sub || decoded.userId || decoded.id);
        } catch (e) {
          // ignore
        }
      }
    }

    if (userId && sessionHash) {
      try {
        const u = await User.findById(userId);
        if (u) {
          if (Array.isArray(u.refreshTokens)) {
            u.refreshTokens = u.refreshTokens.filter((t) => t && t.hash !== sessionHash);
          }
          if (u.refreshTokenIdHash && u.refreshTokenIdHash === sessionHash) {
            u.refreshTokenIdHash = null;
            u.refreshTokenIssuedAt = null;
          }
          await u.save();
        }
      } catch (e) {
        // ignore
      }
    }

    clearRefreshCookie(res);
    return res.status(204).send();
  } catch (e) {
    console.error('[users.logout] error', e && (e.stack || e.message || e))
    return res.status(400).send({ error: 'Logout failed' })
  }
})

// Return the currently authenticated, hydrated user
router.get('/me', auth, async (req, res) => {
  try {
    // req.user is populated by auth middleware
    const user = req.user;
    if (!user) return res.status(404).send({ error: 'User not found' });

    const userObj = user.toObject ? user.toObject() : JSON.parse(JSON.stringify(user));
    if (userObj.password) delete userObj.password;
    if (userObj.__v) delete userObj.__v;

    const hydrated = await hydrateUserProjects(userObj);
    return res.status(200).send({ user: hydrated });
  } catch (err) {
    console.error('get /me error', err);
    return res.status(500).send({ error: 'Failed to load user' });
  }
});

// Update a user
router.put('/update/:_id', auth, requireObjectIdParam('_id'), async (req, res) => {
  // console.log(req.params, req.body);
  try {
    const actorId = String(req.user && (req.user._id || req.user.id) || '')
    const targetId = String(req.params._id || '')
    const globalRole = String(req.user && req.user.role || '').trim()
    const canAdminEdit = globalRole === 'globaladmin' || globalRole === 'superadmin'
    const isSelf = actorId && targetId && actorId === targetId
    if (!isSelf && !canAdminEdit) return res.status(403).send({ error: 'Forbidden' })

    // Sanitize project items to avoid writing duplicated project fields
    // Only these fields can be set here. Never copy other keys onto the user
    // document: Mongoose internals such as `_doc` or `isNew` would let the
    // caller write any field, including the global role.
    const allowed = ['avatar', 'firstName', 'lastName', 'email', 'contact', 'social_media']
    if (canAdminEdit) allowed.push('role', 'projects', 'deleted', 'status')
    const payload = {}
    for (const k of allowed) if (req.body && req.body[k] !== undefined) payload[k] = req.body[k]

    // If email is being changed, validate and ensure uniqueness
    if (payload.email !== undefined) {
      const nextEmail = String(payload.email || '').trim().toLowerCase()
      if (!nextEmail) return res.status(400).send({ error: 'email is required' })
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(nextEmail)) return res.status(400).send({ error: 'Invalid email' })
      const existing = await User.findOne({ email: nextEmail }).select('_id').lean()
      if (existing && String(existing._id) !== String(targetId)) {
        return res.status(400).send({ error: 'Email already registered.' })
      }
      payload.email = nextEmail
    }

    if (Array.isArray(payload.projects)) {
      payload.projects = payload.projects.map((p) => {
        const pid = String(typeof p === 'string' ? p : (p && (p._id || p.id)))
        const role = (typeof p === 'object' && p && p.role) ? p.role : 'user'
        const isDefault = Boolean(typeof p === 'object' && p && p.default)
        return { _id: pid, role, default: isDefault }
      })
    }
    // Basic validation/sanitization for profile signature block to avoid huge payloads
    try {
      // Only validate signature if a non-empty block is provided
      if (payload.contact && payload.contact.signature && typeof payload.contact.signature.block === 'string' && payload.contact.signature.block.trim() !== '') {
        const block = payload.contact.signature.block || ''
        // limit roughly to 300 KB (base64 data length) to avoid large DB writes
        const maxBytes = 300 * 1024
        // approximate bytes from base64 length (strip data:...;base64, prefix)
        const base64 = (block.split(',')[1] || '')
        const approxBytes = Math.ceil((base64.length * 3) / 4)
        if (approxBytes > maxBytes) {
          return res.status(400).send({ error: 'Signature image too large' })
        }
        // ensure it looks like a data URL image
        if (!block.startsWith('data:image/')) {
          return res.status(400).send({ error: 'Invalid signature format' })
        }
      }
    } catch (e) {
      // if any unexpected error during validation, fail safely
      return res.status(400).send({ error: 'Invalid signature payload' })
    }
    // Sanitize perPage preference if present: accept only common page sizes
    try {
      if (payload.contact && payload.contact.perPage !== undefined && payload.contact.perPage !== null) {
        const n = parseInt(String(payload.contact.perPage), 10)
        const allowed = [5, 10, 20, 25, 50, 100]
        if (isNaN(n) || !allowed.includes(n)) {
          // drop invalid value so it doesn't get written
          delete payload.contact.perPage
        } else {
          payload.contact.perPage = n
        }
      }
    } catch (e) {
      // ignore perPage sanitization errors and drop the field
      if (payload.contact) delete payload.contact.perPage
    }
    // Use a find + merge + save flow so partial updates don't fail validation
    const userDoc = await User.findById(req.params._id);
    if (!userDoc) {
      return res.status(404).send({ error: 'User not found' });
    }

    // A new address has yet to be proven
    if (payload.email && payload.email !== userDoc.email) userDoc.verifiedEmail = ''

    // Merge top-level fields from payload into the user document
    for (const key of Object.keys(payload)) {
      // simple assign for most fields; nested objects (contact, social_media) should be provided as objects
      userDoc[key] = payload[key];
    }

    // If password needs to be changed via this endpoint, require a separate flow (change-password)
    await userDoc.save();

    // sanitize user
    const userObj = userDoc.toObject ? userDoc.toObject() : JSON.parse(JSON.stringify(userDoc));
    if (userObj.password) delete userObj.password;
    if (userObj.__v) delete userObj.__v;
    const hydrated = await hydrateUserProjects(userObj);
    res.send({ user: hydrated });
  } catch (error) {
    console.error('[users.update] error', error && (error.stack || error.message || error))
    res.status(400).send({ error: error && error.message ? String(error.message) : 'Failed to update user' });
  }
});

// Change user password (secure): verify current password and hash the new one
router.post('/change-password', auth, changePasswordLimiter, async (req, res) => {
  try {
    const { email, currentPassword, newPassword } = req.body || {};
    if (!currentPassword || !newPassword) {
      return res.status(400).send({ error: 'currentPassword and newPassword are required' });
    }

    // If caller provided an email, ensure it matches the authenticated user.
    if (email) {
      const normalized = String(email).trim().toLowerCase()
      const actual = String(req.user && req.user.email || '').trim().toLowerCase()
      if (actual && normalized && normalized !== actual) {
        return res.status(400).send({ error: 'Email does not match authenticated user' })
      }
    }

    // Load the authenticated user with password for comparison.
    const userId = req.user && (req.user._id || req.user.id)
    const user = userId ? await User.findById(userId).select('+password') : null
    if (!user) return res.status(404).send({ error: 'User not found' })

    // Verify current password using model helper
    if (!(await user.comparePassword(currentPassword))) {
      return res.status(401).send({ error: 'Current password is incorrect' });
    }

    if (typeof newPassword !== 'string' || newPassword.length < 8) {
      return res.status(400).send({ error: 'New password must be at least 8 characters' });
    }

    // Assign raw new password; the User model pre-save hook will hash it
    user.password = newPassword;

    // Revoke all refresh sessions on password change — including the legacy
    // single-slot fields — so every other device is forced to re-authenticate
    // with the new password. The current tab also gets kicked, which the SPA
    // handles gracefully via the re-auth modal on the next 401.
    user.refreshTokens = [];
    user.refreshTokenIdHash = null;
    user.refreshTokenIssuedAt = null;
    // Bump tokenVersion so any still-live access tokens (15-min TTL) issued
    // before the password change are rejected by the auth middleware's tv check.
    user.tokenVersion = Number(user.tokenVersion || 0) + 1;

    await user.save();
    res.send({ message: 'Password updated successfully' });
  } catch (error) {
    console.error('change-password error', error);
    res.status(400).send({ error: error.message || error });
  }
});

// Request a password reset: creates a short-lived token and emails reset link
router.post('/forgot-password', passwordResetLimiter, async (req, res) => {
  try {
    const { email } = req.body || {};
    const normalized = String(email || '').trim().toLowerCase()
    if (!normalized) return res.status(400).send({ error: 'email is required' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) return res.status(400).send({ error: 'Invalid email' })
    const user = await User.findOne({ email: normalized });
    if (!user) return res.status(200).send({ message: 'If that account exists, a reset email has been sent' });

    // generate token
    const token = crypto.randomBytes(32).toString('hex');
    const resetTtlMinutesRaw = Number(process.env.PASSWORD_RESET_TTL_MINUTES || 60)
    const resetTtlMinutes = Number.isFinite(resetTtlMinutesRaw) ? Math.max(5, Math.round(resetTtlMinutesRaw)) : 60
    const expiresAt = new Date(Date.now() + resetTtlMinutes * 60_000)

    // store token
    const pr = new PasswordReset({ userId: user._id, email: user.email, token, expiresAt });
    await pr.save();

    const resetUrl = `${APP_URL}/reset-password?token=${token}`;
    // send email (best-effort)
    try {
      await sendResetEmail({
        to: user.email,
        name: `${user.firstName || ''} ${user.lastName || ''}`.trim(),
        resetUrl,
        expiresMinutes: resetTtlMinutes,
      });
    } catch (e) {
      console.error('forgot-password: failed to send reset email', e);
    }

    // Always respond with success message to avoid user enumeration
    return res.status(200).send({ message: 'If that account exists, a reset email has been sent' });
  } catch (err) {
    console.error('forgot-password error', err);
    return res.status(500).send({ error: 'Failed to process password reset' });
  }
});

// Perform password reset using token
router.post('/reset-password', passwordResetLimiter, async (req, res) => {
  try {
    const token = normalizePasswordResetToken(req.body && req.body.token)
    const newPassword = req.body && req.body.newPassword
    if (!token || !newPassword) return res.status(400).send({ error: 'token and newPassword are required' });
    if (typeof newPassword !== 'string' || newPassword.length < 8) return res.status(400).send({ error: 'New password must be at least 8 characters' });

    const pr = await PasswordReset.findOne({ token });
    if (!pr) return res.status(400).send({ error: 'Invalid or expired token' });
    if (pr.used) return res.status(400).send({ error: 'Token already used' });
    if (pr.expiresAt < new Date()) return res.status(400).send({ error: 'Token expired' });

    const user = await User.findById(pr.userId).select('+password');
    if (!user) return res.status(404).send({ error: 'User not found' });

    user.password = newPassword;
    if (pr.email && pr.email === user.email) user.verifiedEmail = pr.email;
    // Reset is a privileged credential change — assume the prior owner may be
    // compromised. Revoke every refresh session and bump tokenVersion so any
    // outstanding access tokens (15-min TTL) issued before the reset are also
    // rejected by the auth middleware's tv check. Mirrors /change-password.
    user.refreshTokens = [];
    user.refreshTokenIdHash = null;
    user.refreshTokenIssuedAt = null;
    user.tokenVersion = Number(user.tokenVersion || 0) + 1;
    await user.save();

    pr.used = true;
    await pr.save();

    return res.status(200).send({ message: 'Password has been reset successfully' });
  } catch (err) {
    console.error('reset-password error', err);
    return res.status(500).send({ error: 'Failed to reset password' });
  }
});

module.exports = router;
