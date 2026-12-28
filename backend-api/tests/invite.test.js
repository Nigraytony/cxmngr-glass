const request = require('supertest');
const mongoose = require('mongoose');
const assert = require('assert');
const { clearDb, withCsrf } = require('./testUtils');

// Ensure test mode so mailer is short-circuited
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
const mailSpy = require('./mailSpy');

describe('Invite flow integration', function () {
  this.timeout(30000);
  let app;

  before(async () => {
    // reset mail spy before test run
    mailSpy.reset();
  // Prefer external MongoDB if provided (Atlas or CI service). If absent, default to localhost service.
  if (!process.env.MONGODB_URI || !String(process.env.MONGODB_URI).startsWith('mongodb')) {
    process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/test';
  }
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
    // Ensure mailer doesn't fail the transaction in tests; it's caught by the route.
    process.env.SMTP_HOST = process.env.SMTP_HOST || 'localhost';
    process.env.SMTP_PORT = process.env.SMTP_PORT || '2525';

    // Ensure a fresh app instance so connectMongo() runs after previous tests disconnected
    try { delete require.cache[require.resolve('../index')]; } catch (e) {}
    // Require the app after env is configured so DB connects to the server
    app = require('../index.js');

    // Wait for mongoose to connect (connectMongo in index.js attempts connection)
    const deadline = Date.now() + 10000;
    while (mongoose.connection.readyState !== 1 && Date.now() < deadline) {
      // eslint-disable-next-line no-await-in-loop
      await new Promise((r) => setTimeout(r, 100));
    }
    if (mongoose.connection.readyState !== 1) {
      throw new Error('Failed to connect to in-memory mongo');
    }
    await clearDb()
  });

  after(async () => {
    try { await mongoose.disconnect(); } catch (e) {}
  });

  beforeEach(async () => {
    // reset mailSpy between test cases
    mailSpy.reset();
    await clearDb()
  });

  it('creates an invite for a non-existing user and allows acceptance after registration', async () => {
    // 1) Register inviter
    const inviterRes = await withCsrf(request(app)
      .post('/api/users/register'))
      .send({ email: 'inviter@example.com', password: 'password123', firstName: 'Inv', lastName: 'Iter', company: 'TestCo' });
    if (inviterRes.status !== 201) {
      console.error('inviter register failed:', inviterRes.status, inviterRes.body);
    }
    assert(inviterRes.status === 201, `expected 201 from register, got ${inviterRes.status}`);
    const inviterToken = inviterRes.body.accessToken;
    const inviterUser = inviterRes.body.user;
    assert(inviterToken, 'inviter should receive a token');

    // 2) Create a project using inviter's userId
    const projectRes = await withCsrf(request(app)
      .post('/api/projects'))
      .set('Authorization', `Bearer ${inviterToken}`)
      .send({ userId: inviterUser._id, name: 'Test Project', client: 'TestClient' });
    if (projectRes.status !== 201) console.error('create project failed:', projectRes.status, projectRes.body);
    assert(projectRes.status === 201, `expected 201 from create project, got ${projectRes.status}`);
    const project = projectRes.body;

    // 3) Invite a new user (who does not yet exist)
    const inviteRes = await withCsrf(request(app)
      .post('/api/projects/addUser'))
      .set('Authorization', `Bearer ${inviterToken}`)
      .send({ projectId: project._id, email: 'invitee@example.com', role: 'user', inviterName: 'Inviter' });
  if (inviteRes.status !== 200) throw new Error('addUser failed: ' + JSON.stringify(inviteRes.body));
  if (!(inviteRes.body.message === 'Invitation sent' || inviteRes.body.message === 'OK' || inviteRes.body.message === 'Invitation sent')) throw new Error('expected invitation to be sent; got: ' + JSON.stringify(inviteRes.body));
  // Assert that an invite email payload was produced via mailSpy
  const sentEmail = mailSpy.last();
  if (!sentEmail) throw new Error('expected sendInviteEmail to be called during addUser');
  assert.strictEqual(sentEmail.to, 'invitee@example.com', 'email should be addressed to invitee');
  assert.strictEqual(sentEmail.projectName, project.name, 'email should include the project name');
  assert(sentEmail.inviterName === 'Inviter' || typeof sentEmail.inviterName === 'string', 'inviterName should be present');
  assert(sentEmail.acceptUrl && sentEmail.acceptUrl.includes('/register?invite='), 'acceptUrl should contain invite token');
    const invitesList = await request(app)
      .get(`/api/projects/${project._id}/invites`)
      .set('Authorization', `Bearer ${inviterToken}`);
    if (invitesList.status !== 200) throw new Error('list invites failed: ' + JSON.stringify(invitesList.body));
    assert(Array.isArray(invitesList.body), 'invites list should be an array');
    assert(invitesList.body.length >= 1, 'should have at least one invite');
    const inviteObj = invitesList.body[0];

    // 4) Register the invitee
    const invitee = await withCsrf(request(app)
      .post('/api/users/register'))
      .send({ email: 'invitee@example.com', password: 'password123', firstName: 'Invitee', lastName: 'Person', company: 'TestCo' });
    if (invitee.status !== 201) throw new Error('invitee register failed: ' + JSON.stringify(invitee.body));
    const inviteeToken = invitee.body.accessToken;
    const inviteeUser = invitee.body.user;
    assert(inviteeToken, 'invitee should receive a token');

    // 5) Verify the invite appears in the invitee's "my-invites" list
    const myInvites = await request(app)
      .get('/api/projects/my-invites')
      .set('Authorization', `Bearer ${inviteeToken}`);
    if (myInvites.status !== 200) throw new Error('my-invites failed: ' + JSON.stringify(myInvites.body));
    assert(Array.isArray(myInvites.body), 'my-invites should return an array');
    const foundInvite = myInvites.body.find((i) => String(i.project._id) === String(project._id));
    assert(foundInvite, 'invite should be present in my-invites for the registered invitee');

    // 6) Accept the invite by token as the authenticated invitee
    const acceptRes = await withCsrf(request(app)
      .post('/api/projects/accept-invite'))
      .set('Authorization', `Bearer ${inviteeToken}`)
      .send({ token: mailSpy.token(inviteObj.email) });
    if (acceptRes.status !== 200) throw new Error('accept-invite failed: ' + JSON.stringify(acceptRes.body));
    assert(acceptRes.body.message && acceptRes.body.message.toLowerCase().includes('invite accepted'), 'expected invite accepted response');

    // 7) Verify the project now contains the invitee
    const projectAfter = await request(app)
      .get(`/api/projects/${project._id}`)
      .set('Authorization', `Bearer ${inviterToken}`);
    if (projectAfter.status !== 200) throw new Error('get project after accept failed: ' + JSON.stringify(projectAfter.body));
    const team = projectAfter.body.team || [];
    const found = team.find((t) => String(t.email).toLowerCase() === 'invitee@example.com');
    assert(found, 'project team should include the invitee after acceptance');

    // 7) Verify the invitee's /me shows the project in their projects array
    const me = await request(app)
      .get('/api/users/me')
      .set('Authorization', `Bearer ${inviteeToken}`)
      .expect(200);
    const userProjects = (me.body.user && me.body.user.projects) || [];
    const hasProject = userProjects.some((p) => String(p._id) === String(project._id));
    assert(hasProject, 'invitee user should have the project in their projects list');
  });

  it('rejects acceptance by id when invite email does not match the authenticated user', async () => {
    // inviter
    const inviter = await withCsrf(request(app)
      .post('/api/users/register'))
      .send({ email: 'inviter2@example.com', password: 'password123', firstName: 'Inv2', lastName: 'Iter', company: 'TestCo' });
    assert(inviter.status === 201);
    const inviterToken = inviter.body.accessToken;
    const inviterUser = inviter.body.user;

    // project
    const projectRes = await withCsrf(request(app)
      .post('/api/projects'))
      .set('Authorization', `Bearer ${inviterToken}`)
      .send({ userId: inviterUser._id, name: 'ProjMismatch', client: 'TestClient' });
    assert(projectRes.status === 201);
    const project = projectRes.body;

    // invite someone to 'target@example.com'
    const inviteRes = await withCsrf(request(app)
      .post('/api/projects/addUser'))
      .set('Authorization', `Bearer ${inviterToken}`)
      .send({ projectId: project._id, email: 'target@example.com', role: 'user', inviterName: 'Inviter2' });
    assert(inviteRes.status === 200);
    const invitesList = await request(app)
      .get(`/api/projects/${project._id}/invites`)
      .set('Authorization', `Bearer ${inviterToken}`);
    assert(invitesList.status === 200 && invitesList.body.length >= 1);
    const inviteObj = invitesList.body[0];

    // register a different user
    const other = await withCsrf(request(app)
      .post('/api/users/register'))
      .send({ email: 'otheruser@example.com', password: 'password123', firstName: 'Other', lastName: 'User', company: 'TestCo' });
    assert(other.status === 201);
    const otherToken = other.body.accessToken;

    // attempt to accept by id as the wrong user -> should be 403
    const inviteId = inviteObj.id || inviteObj._id || inviteObj;
    const accept = await withCsrf(request(app)
      .post(`/api/projects/invitations/${inviteId}/accept`))
      .set('Authorization', `Bearer ${otherToken}`)
      .send();
    assert(accept.status === 403, `expected 403 for email mismatch, got ${accept.status} ${JSON.stringify(accept.body)}`);
    assert(accept.body && accept.body.error && accept.body.error.toLowerCase().includes('invite email mismatch'));
  });

  it('rejects token-based accept-invite when invite email does not match the authenticated user', async () => {
    // Regression test for invite-hijack security fix: even with a valid token,
    // the redeeming user's email must match the invite. The previously-shipped
    // /accept-invite token path skipped this check, so any logged-in user who
    // obtained a token (URL leak, mail forwarder, log) could join the project.
    const inviter = await withCsrf(request(app)
      .post('/api/users/register'))
      .send({ email: 'inviter-hijack@example.com', password: 'password123', firstName: 'Hij', lastName: 'Iter', company: 'TestCo' });
    assert(inviter.status === 201);
    const inviterToken = inviter.body.accessToken;
    const inviterUser = inviter.body.user;

    const projectRes = await withCsrf(request(app)
      .post('/api/projects'))
      .set('Authorization', `Bearer ${inviterToken}`)
      .send({ userId: inviterUser._id, name: 'ProjHijack', client: 'TestClient' });
    assert(projectRes.status === 201);
    const project = projectRes.body;

    const inviteRes = await withCsrf(request(app)
      .post('/api/projects/addUser'))
      .set('Authorization', `Bearer ${inviterToken}`)
      .send({ projectId: project._id, email: 'target-hijack@example.com', role: 'user', inviterName: 'Inviter' });
    assert(inviteRes.status === 200);
    const invitesList = await request(app)
      .get(`/api/projects/${project._id}/invites`)
      .set('Authorization', `Bearer ${inviterToken}`);
    assert(invitesList.status === 200 && invitesList.body.length >= 1);
    const inviteObj = invitesList.body[0];

    // Register an attacker who somehow obtained the token.
    const attacker = await withCsrf(request(app)
      .post('/api/users/register'))
      .send({ email: 'attacker-hijack@example.com', password: 'password123', firstName: 'Att', lastName: 'Acker', company: 'TestCo' });
    assert(attacker.status === 201);
    const attackerToken = attacker.body.accessToken;

    const accept = await withCsrf(request(app)
      .post('/api/projects/accept-invite'))
      .set('Authorization', `Bearer ${attackerToken}`)
      .send({ token: mailSpy.token(inviteObj.email) });
    assert(accept.status === 403, `expected 403 for token-based email mismatch, got ${accept.status} ${JSON.stringify(accept.body)}`);
    assert(accept.body && accept.body.error && accept.body.error.toLowerCase().includes('invite email mismatch'));

    // The invite must still be unaccepted so the legitimate recipient can use it.
    const invitesAfter = await request(app)
      .get(`/api/projects/${project._id}/invites`)
      .set('Authorization', `Bearer ${inviterToken}`);
    assert(invitesAfter.status === 200);
    const sameInvite = invitesAfter.body.find((i) => i._id === inviteObj._id);
    assert(sameInvite && sameInvite.accepted !== true, 'invite must remain pending after a rejected accept');
  });

  it('rejects accepting an already accepted invite', async () => {
    // inviter
    const inviter = await withCsrf(request(app)
      .post('/api/users/register'))
      .send({ email: 'inviter3@example.com', password: 'password123', firstName: 'Inv3', lastName: 'Iter', company: 'TestCo' });
    assert(inviter.status === 201);
    const inviterToken = inviter.body.accessToken;
    const inviterUser = inviter.body.user;

    // project
    const projectRes = await withCsrf(request(app)
      .post('/api/projects'))
      .set('Authorization', `Bearer ${inviterToken}`)
      .send({ userId: inviterUser._id, name: 'ProjDuplicate', client: 'TestClient' });
    assert(projectRes.status === 201);
    const project = projectRes.body;

    // invite
    const inviteRes = await withCsrf(request(app)
      .post('/api/projects/addUser'))
      .set('Authorization', `Bearer ${inviterToken}`)
      .send({ projectId: project._id, email: 'dup@example.com', role: 'user', inviterName: 'Inviter3' });
    assert(inviteRes.status === 200);
    const invitesList = await request(app)
      .get(`/api/projects/${project._id}/invites`)
      .set('Authorization', `Bearer ${inviterToken}`);
    assert(invitesList.status === 200 && invitesList.body.length >= 1);
    const inviteObj = invitesList.body[0];

    // register the invitee
    const invitee = await withCsrf(request(app)
      .post('/api/users/register'))
      .send({ email: 'dup@example.com', password: 'password123', firstName: 'Dup', lastName: 'User', company: 'TestCo' });
    assert(invitee.status === 201);
    const inviteeToken = invitee.body.accessToken;

    // accept once (by token)
    const accept1 = await withCsrf(request(app)
      .post('/api/projects/accept-invite'))
      .set('Authorization', `Bearer ${inviteeToken}`)
      .send({ token: mailSpy.token(inviteObj.email) });
    assert(accept1.status === 200);

    // accept again -> should be 400 (already accepted)
    const accept2 = await withCsrf(request(app)
      .post('/api/projects/accept-invite'))
      .set('Authorization', `Bearer ${inviteeToken}`)
      .send({ token: mailSpy.token(inviteObj.email) });
    assert(accept2.status === 400 || accept2.status === 409, `expected 400/409 for already accepted, got ${accept2.status}`);
    assert(accept2.body && accept2.body.error && (accept2.body.error.toLowerCase().includes('already accepted') || accept2.body.error.toLowerCase().includes('accepted')));
  });

  it('returns 404 for invalid invite token on accept-invite', async () => {
    // register a user
    const user = await withCsrf(request(app)
      .post('/api/users/register'))
      .send({ email: 'someuser@example.com', password: 'password123', firstName: 'Some', lastName: 'User', company: 'TestCo' });
    assert(user.status === 201);
    const token = user.body.accessToken;

    // attempt to accept with an invalid token
    const res = await withCsrf(request(app)
      .post('/api/projects/accept-invite'))
      .set('Authorization', `Bearer ${token}`)
      .send({ token: 'this-token-does-not-exist' });
    assert(res.status === 404, `expected 404 for missing invite token, got ${res.status}`);
    assert(res.body && res.body.error && res.body.error.toLowerCase().includes('invite not found'));
  });

  it('matches invites case-insensitively (invite created with mixed-case email)', async () => {
    // inviter
    const inviter = await withCsrf(request(app)
      .post('/api/users/register'))
      .send({ email: 'inviter-case@example.com', password: 'password123', firstName: 'InvCase', lastName: 'Iter', company: 'TestCo' });
    assert(inviter.status === 201);
    const inviterToken = inviter.body.accessToken;
    const inviterUser = inviter.body.user;

    // project
    const projectRes = await withCsrf(request(app)
      .post('/api/projects'))
      .set('Authorization', `Bearer ${inviterToken}`)
      .send({ userId: inviterUser._id, name: 'ProjCase', client: 'TestClient' });
    assert(projectRes.status === 201);
    const project = projectRes.body;

    // invite with mixed-case email
    const mixedEmail = 'InviteMixed@Example.COM';
    const inviteRes = await withCsrf(request(app)
      .post('/api/projects/addUser'))
      .set('Authorization', `Bearer ${inviterToken}`)
      .send({ projectId: project._id, email: mixedEmail, role: 'user', inviterName: 'InvCase' });
    assert(inviteRes.status === 200);

    // register invitee with lowercase email
    const invitee = await withCsrf(request(app)
      .post('/api/users/register'))
      .send({ email: 'invitemixed@example.com', password: 'password123', firstName: 'Case', lastName: 'Invite', company: 'TestCo' });
    assert(invitee.status === 201);
    const inviteeToken = invitee.body.accessToken;

    // my-invites should include the invitation even though case differs
    const myInvites = await request(app)
      .get('/api/projects/my-invites')
      .set('Authorization', `Bearer ${inviteeToken}`);
    assert(myInvites.status === 200);
    const found = myInvites.body.find(i => String(i.project._id) === String(project._id));
    assert(found, 'expected to find invite in my-invites despite case differences');
  });

  // Additional normalization tests for user emails
  it('stores user emails lowercased when registering via API', async () => {
    const res = await withCsrf(request(app)
      .post('/api/users/register'))
      .send({ email: 'NormTest@Example.COM', password: 'password123', firstName: 'Norm', lastName: 'Test', company: 'TestCo' });
    assert(res.status === 201);
    const User = require('../models/user');
    const u = await User.findOne({ _id: res.body.user._id }).lean();
    assert(u && u.email === 'normtest@example.com', 'expected stored email to be lowercased')
  });

  it('normalizes email when updating user model directly', async () => {
    const res = await withCsrf(request(app)
      .post('/api/users/register'))
      .send({ email: 'UpdateTest@Example.COM', password: 'password123', firstName: 'Upd', lastName: 'Test', company: 'TestCo' });
    assert(res.status === 201);
    const User = require('../models/user');
    const u = await User.findById(res.body.user._id);
    u.email = 'ChangedCase@Example.COM';
    await u.save();
    const reloaded = await User.findById(u._id).lean();
    assert(reloaded && reloaded.email === 'changedcase@example.com', 'expected email normalization on update')
  });

  // RBAC integration tests appended here to reuse the same in-memory replica set
  it('permits a user with a role that has the permission', async () => {
    const Role = require('../models/role');
    // create a role with the test permission
    await Role.create({ name: 'tester', permissions: ['rbac.test'] });

    // create a user with default role via register, then set the role directly in DB
    const reg = await withCsrf(request(app)
      .post('/api/users/register'))
      .send({ email: 'rbac-user@example.com', password: 'password123', firstName: 'RBAC', lastName: 'User', company: 'TestCo' });
    assert(reg.status === 201, `register failed: ${reg.status} ${JSON.stringify(reg.body)}`);
    const User = require('../models/user');
    // Directly update underlying collection to set a custom role value that is not part of the enum
    await mongoose.connection.db.collection('users').updateOne({ _id: new mongoose.Types.ObjectId(reg.body.user._id) }, { $set: { role: 'tester' } });
    // perform a login (or reuse returned token) — register returned a token for the original role, but role is stored on the DB now
    const token = reg.body.accessToken;

    const res = await request(app)
      .get('/api/rbac/check')
      .set('Authorization', `Bearer ${token}`);
    assert(res.status === 200, `expected 200 for permitted user, got ${res.status}`);
    assert(res.body && res.body.ok === true, 'expected ok:true');
  });

  it('rejects a user whose role does not include the permission', async () => {
    const Role = require('../models/role');
    await Role.create({ name: 'nope', permissions: [] });

    const reg = await withCsrf(request(app)
      .post('/api/users/register'))
      .send({ email: 'rbac-nope@example.com', password: 'password123', firstName: 'No', lastName: 'Perm', company: 'TestCo' });
    assert(reg.status === 201);
    await mongoose.connection.db.collection('users').updateOne({ _id: new mongoose.Types.ObjectId(reg.body.user._id) }, { $set: { role: 'nope' } });
    const token = reg.body.accessToken;

    const res = await request(app)
      .get('/api/rbac/check')
      .set('Authorization', `Bearer ${token}`);
    assert(res.status === 403, `expected 403 for forbidden user, got ${res.status}`);
  });

  // Project role templates and member permissions
  it('creates and lists project role templates', async () => {
    const inviterRes = await withCsrf(request(app)
      .post('/api/users/register'))
      .send({ email: 'tpl-inviter@example.com', password: 'password123', firstName: 'Tpl', lastName: 'Inv', company: 'TestCo' });
    assert(inviterRes.status === 201);
    const inviterToken = inviterRes.body.accessToken;
    const inviterUser = inviterRes.body.user;

    const projectRes = await withCsrf(request(app)
      .post('/api/projects'))
      .set('Authorization', `Bearer ${inviterToken}`)
      .send({ userId: inviterUser._id, name: 'TplProject', client: 'TestClient' });
    assert(projectRes.status === 201);
    const project = projectRes.body;

    // create a template
    const tplPayload = { name: 'Viewer', description: 'Can view things', permissions: ['issues.read', 'activities.read'] };
    const createRes = await withCsrf(request(app)
      .post(`/api/projects/${project._id}/roles`))
      .set('Authorization', `Bearer ${inviterToken}`)
      .send(tplPayload);
    assert(createRes.status === 201, `create template failed: ${createRes.status} ${JSON.stringify(createRes.body)}`);
    assert(createRes.body && createRes.body.roleTemplate && createRes.body.roleTemplate._id, 'created template should be returned');

    const listRes = await request(app)
      .get(`/api/projects/${project._id}/roles`)
      .set('Authorization', `Bearer ${inviterToken}`);
    assert(listRes.status === 200);
    assert(Array.isArray(listRes.body.roleTemplates));
    const found = listRes.body.roleTemplates.find((r) => String(r._id) === String(createRes.body.roleTemplate._id));
    assert(found, 'created template should be listed');
  });

  it('adds existing user with roleTemplateId and copies permissions', async () => {
    // setup inviter + project
    const inviter = await withCsrf(request(app)
      .post('/api/users/register'))
      .send({ email: 'add-inviter@example.com', password: 'password123', firstName: 'Add', lastName: 'Inv', company: 'TestCo' });
    assert(inviter.status === 201);
    const inviterToken = inviter.body.accessToken;
    const inviterUser = inviter.body.user;

    const projectRes = await withCsrf(request(app)
      .post('/api/projects'))
      .set('Authorization', `Bearer ${inviterToken}`)
      .send({ userId: inviterUser._id, name: 'AddProject', client: 'TestClient' });
    assert(projectRes.status === 201);
    const project = projectRes.body;

    // create template
    const tpl = { name: 'Editor', permissions: ['issues.create', 'issues.update', 'activities.update'] };
    const createTpl = await withCsrf(request(app)
      .post(`/api/projects/${project._id}/roles`))
      .set('Authorization', `Bearer ${inviterToken}`)
      .send(tpl);
    assert(createTpl.status === 201);
    const tplId = createTpl.body.roleTemplate._id;

    // register an existing user to be added
    const userRes = await withCsrf(request(app)
      .post('/api/users/register'))
      .send({ email: 'existing-user@example.com', password: 'password123', firstName: 'Exist', lastName: 'User', company: 'TestCo' });
    assert(userRes.status === 201);

    // add the existing user using roleTemplateId
    const addRes = await withCsrf(request(app)
      .post('/api/projects/addUser'))
      .set('Authorization', `Bearer ${inviterToken}`)
      .send({ projectId: project._id, email: 'existing-user@example.com', roleTemplateId: tplId, inviterName: 'AddInv' });
    assert(addRes.status === 200);

    // fetch project and verify member permissions copied
    const projectAfter = await request(app)
      .get(`/api/projects/${project._id}`)
      .set('Authorization', `Bearer ${inviterToken}`);
    assert(projectAfter.status === 200);
    const team = projectAfter.body.team || [];
    const member = team.find((t) => String(t.email).toLowerCase() === 'existing-user@example.com');
    assert(member, 'member should be on project');
    assert(Array.isArray(member.permissions), 'member.permissions should be an array');
    assert(member.permissions.includes('issues.create') && member.permissions.includes('issues.update'), 'expected template permissions copied');
  });

  it('invites non-existing user with roleTemplateId and applies on accept', async () => {
    const inviter = await withCsrf(request(app)
      .post('/api/users/register'))
      .send({ email: 'invite-inviter@example.com', password: 'password123', firstName: 'Inv3', lastName: 'Tpl', company: 'TestCo' });
    assert(inviter.status === 201);
    const inviterToken = inviter.body.accessToken;
    const inviterUser = inviter.body.user;

    const projectRes = await withCsrf(request(app)
      .post('/api/projects'))
      .set('Authorization', `Bearer ${inviterToken}`)
      .send({ userId: inviterUser._id, name: 'InviteTplProject', client: 'TestClient' });
    assert(projectRes.status === 201);
    const project = projectRes.body;

    // create a template
    const tpl = { name: 'ViewerX', permissions: ['issues.read', 'activities.read'] };
    const createTpl = await withCsrf(request(app)
      .post(`/api/projects/${project._id}/roles`))
      .set('Authorization', `Bearer ${inviterToken}`)
      .send(tpl);
    assert(createTpl.status === 201);
    const tplId = createTpl.body.roleTemplate._id;

    // invite a new user with roleTemplateId
    const email = 'invitee-template@example.com';
    const inviteRes = await withCsrf(request(app)
      .post('/api/projects/addUser'))
      .set('Authorization', `Bearer ${inviterToken}`)
      .send({ projectId: project._id, email, roleTemplateId: tplId, inviterName: 'TplInv' });
    assert(inviteRes.status === 200);
    const sent = mailSpy.last();
    assert(sent && sent.to === email);
    assert(sent.acceptUrl && sent.acceptUrl.includes('/register?invite='));

    // list invites and get token
    const invitesList = await request(app)
      .get(`/api/projects/${project._id}/invites`)
      .set('Authorization', `Bearer ${inviterToken}`);
    assert(invitesList.status === 200 && invitesList.body.length >= 1);
    const inviteObj = invitesList.body.find(i => String(i.email).toLowerCase() === String(email).toLowerCase());
    assert(inviteObj, 'expected invite in list');

    // register invitee
    const reg = await withCsrf(request(app)
      .post('/api/users/register'))
      .send({ email, password: 'password123', firstName: 'Invtee', lastName: 'Tpl', company: 'TestCo' });
    assert(reg.status === 201);
    const token = reg.body.accessToken;

    // accept invite by token
    const accept = await withCsrf(request(app)
      .post('/api/projects/accept-invite'))
      .set('Authorization', `Bearer ${token}`)
      .send({ token: mailSpy.token(inviteObj.email) });
    assert(accept.status === 200);

    // verify project has member with copied permissions
    const projectAfter = await request(app)
      .get(`/api/projects/${project._id}`)
      .set('Authorization', `Bearer ${inviterToken}`);
    assert(projectAfter.status === 200);
    const member = (projectAfter.body.team || []).find((t) => String(t.email).toLowerCase() === String(email).toLowerCase());
    assert(member, 'invitee should be on project after accept');
    assert(Array.isArray(member.permissions), 'invited member should have permissions array');
    assert(member.permissions.includes('issues.read'));
  });

  it('updates a team member permissions via endpoint', async () => {
    // setup inviter + project + member
    const inviter = await withCsrf(request(app)
      .post('/api/users/register'))
      .send({ email: 'perm-inviter@example.com', password: 'password123', firstName: 'Perm', lastName: 'Inv', company: 'TestCo' });
    assert(inviter.status === 201);
    const inviterToken = inviter.body.accessToken;
    const inviterUser = inviter.body.user;

    const projectRes = await withCsrf(request(app)
      .post('/api/projects'))
      .set('Authorization', `Bearer ${inviterToken}`)
      .send({ userId: inviterUser._id, name: 'PermProject', client: 'TestClient' });
    assert(projectRes.status === 201);
    const project = projectRes.body;

    // register a member and add them
    const memberReg = await withCsrf(request(app)
      .post('/api/users/register'))
      .send({ email: 'perm-member@example.com', password: 'password123', firstName: 'Perm', lastName: 'Member', company: 'TestCo' });
    assert(memberReg.status === 201);

    const addRes = await withCsrf(request(app)
      .post('/api/projects/addUser'))
      .set('Authorization', `Bearer ${inviterToken}`)
      .send({ projectId: project._id, email: 'perm-member@example.com', role: 'user', inviterName: 'PermInv' });
    assert(addRes.status === 200);

    // fetch project to find member id
    const projectAfter = await request(app)
      .get(`/api/projects/${project._id}`)
      .set('Authorization', `Bearer ${inviterToken}`);
    const member = (projectAfter.body.team || []).find((t) => String(t.email).toLowerCase() === 'perm-member@example.com');
    assert(member);
    const memberId = member._id || member.id || member.email;

    // update permissions
    const newPerms = ['issues.create', 'issues.delete'];
    const upd = await withCsrf(request(app)
      .put(`/api/projects/${project._id}/team/${memberId}/permissions`))
      .set('Authorization', `Bearer ${inviterToken}`)
      .send({ permissions: newPerms });
    assert(upd.status === 200, `update perms failed: ${upd.status} ${JSON.stringify(upd.body)}`);
    assert(upd.body && Array.isArray(upd.body.member.permissions));
    assert(upd.body.member.permissions.includes('issues.delete'));

    // verify persisted
    const projectFinal = await request(app)
      .get(`/api/projects/${project._id}`)
      .set('Authorization', `Bearer ${inviterToken}`);
    const m2 = (projectFinal.body.team || []).find((t) => String(t._id) === String(memberId) || String((t.email || '')).toLowerCase() === 'perm-member@example.com');
    assert(m2 && Array.isArray(m2.permissions) && m2.permissions.includes('issues.delete'));
  });

  describe('access through an invitation', () => {
    const call = (method, path, body, who) => withCsrf(request(app)[method](path)).set('Authorization', `Bearer ${who.token}`).send(body);
    const users = () => mongoose.model('User');
    const projects = () => mongoose.model('Project');
    async function register(email) {
      const r = await withCsrf(request(app).post('/api/users/register')).send({ email, password: 'password123', firstName: 'F', lastName: 'L', company: 'C' });
      assert.strictEqual(r.status, 201);
      return { email, id: r.body.user._id, token: r.body.accessToken };
    }
    async function setup() {
      const owner = await register('owner@example.com');
      const { body: project } = await call('post', '/api/projects', { name: 'P', client: 'C' }, owner);
      const invite = async (email, role = 'admin') => {
        const r = await call('post', '/api/projects/addUser', { projectId: project._id, email, role }, owner);
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        return r.body.inviteId;
      };
      const sees = async (who) => {
        const one = (await call('get', `/api/issues?projectId=${project._id}`, undefined, who)).status;
        const list = (await call('get', '/api/projects', undefined, who)).body.items;
        assert.strictEqual(one === 200, list.length > 0, 'the project list and the project disagree');
        return one === 200;
      };
      return { owner, project, invite, sees, accept: (id, who, body = {}) => call('post', `/api/projects/invitations/${id}/accept`, body, who) };
    }

    it('gives nothing before it is accepted, with or without an account', async () => {
      const { invite, sees } = await setup();
      const existing = await register('existing@example.com');
      await invite('existing@example.com');
      assert(mailSpy.token('existing@example.com'), 'people with an account are emailed too');
      await invite('new@example.com');
      const fresh = await register('new@example.com');
      assert.strictEqual(await sees(existing), false);
      assert.strictEqual(await sees(fresh), false);
    });

    it('needs the emailed link when the address is unproven', async () => {
      const { invite, sees, accept } = await setup();
      const id = await invite('new@example.com');
      const who = await register('new@example.com');
      mailSpy.reset();
      const r = await accept(id, who);
      assert.strictEqual(r.status, 403);
      assert.strictEqual(r.body.code, 'EMAIL_CONFIRMATION_SENT');
      assert(!JSON.stringify(r.body).includes(mailSpy.token('new@example.com')), 'the token must only be in the email');
      assert.strictEqual(await sees(who), false);
      assert.strictEqual((await accept(id, who, { token: 'a'.repeat(40) })).status, 403);

      assert.strictEqual((await accept(id, who, { token: mailSpy.token('new@example.com') })).status, 200);
      assert.strictEqual(await sees(who), true);
    });

    it('asks only once per address', async () => {
      const { owner, invite, accept } = await setup();
      const id = await invite('new@example.com');
      const who = await register('new@example.com');
      assert.strictEqual((await accept(id, who, { token: mailSpy.token('new@example.com') })).status, 200);
      const { body: second } = await call('post', '/api/projects', { name: 'Q', client: 'C' }, owner);
      const { body } = await call('post', '/api/projects/addUser', { projectId: second._id, email: who.email, role: 'user' }, owner);
      assert.strictEqual((await accept(body.inviteId, who)).status, 200);

      // Another address has to be proven again.
      const changed = await call('put', `/api/users/update/${who.id}`, { email: 'other@example.com', verifiedEmail: 'other@example.com' }, who);
      assert.strictEqual(changed.status, 200);
      const { body: third } = await call('post', '/api/projects', { name: 'R', client: 'C' }, owner);
      const other = await call('post', '/api/projects/addUser', { projectId: third._id, email: 'other@example.com', role: 'user' }, owner);
      assert.strictEqual((await accept(other.body.inviteId, who)).status, 403);
    });

    it("never shows the link's token to managers or invitees", async () => {
      const { owner, project, invite } = await setup();
      await invite('new@example.com');
      const who = await register('new@example.com');
      const secret = mailSpy.token('new@example.com');
      for (const [path, reader] of [[`/api/projects/${project._id}/invites`, owner], [`/api/projects/${project._id}`, owner], ['/api/projects/my-invites', who]]) {
        // eslint-disable-next-line no-await-in-loop
        const r = await call('get', path, undefined, reader);
        assert.strictEqual(r.status, 200);
        assert(!JSON.stringify(r.body).includes(secret), path);
      }
    });

    it('a password reset proves the address it was sent to, and no other', async () => {
      const { invite, accept } = await setup();
      const id = await invite('victim@example.com');
      const PasswordReset = mongoose.model('PasswordReset');
      const reset = async (email) => {
        await withCsrf(request(app).post('/api/users/forgot-password')).send({ email });
        return (await PasswordReset.findOne({}).sort({ _id: -1 }).lean()).token;
      };
      const login = async (email) => (await withCsrf(request(app).post('/api/users/login')).send({ email, password: 'password456' })).body.accessToken;
      const useReset = async (token) => assert.strictEqual((await withCsrf(request(app).post('/api/users/reset-password')).send({ token, newPassword: 'password456' })).status, 200);

      const who = await register('mine@example.com');
      const token = await reset('mine@example.com');
      await call('put', `/api/users/update/${who.id}`, { email: 'victim@example.com' }, who);
      await useReset(token);
      who.token = await login('victim@example.com');
      assert.strictEqual((await accept(id, who)).status, 403);

      await useReset(await reset('victim@example.com'));
      who.token = await login('victim@example.com');
      assert.strictEqual((await accept(id, who)).status, 200);
    });

    it('matches members by account, and by email only where no account is named', async () => {
      const { owner, project, sees } = await setup();
      const add = (entry) => projects().updateOne({ _id: project._id }, { $push: { team: { role: 'admin', status: 'active', ...entry } } });
      // The member changed address; someone else then registered with the old one.
      await add({ _id: owner.id, email: 'old@example.com' });
      const reused = await register('old@example.com');
      const issues = (who) => call('get', `/api/issues?projectId=${project._id}`, undefined, who).then((r) => r.status);
      assert.strictEqual(await sees(reused), false);

      await add({ email: 'legacy@example.com' });
      const legacy = await register('legacy@example.com');
      assert.strictEqual(await issues(legacy), 403, 'a new account has yet to prove the address');
      await users().updateOne({ _id: legacy.id }, { $unset: { verifiedEmail: 1 } });
      assert.strictEqual(await issues(legacy), 200, 'accounts from before keep their access');
    });

    it('keeps the role a manager set while the invitation was open', async () => {
      const { project, invite, accept } = await setup();
      await register('new@example.com').then(async (who) => {
        const id = await invite('new@example.com', 'admin');
        await projects().updateOne({ _id: project._id, 'team.email': who.email }, { $set: { 'team.$.role': 'Client', 'team.$.permissions': ['issues.read'] } });
        assert.strictEqual((await accept(id, who, { token: mailSpy.token(who.email) })).status, 200);
        const member = (await projects().findById(project._id).lean()).team.find((t) => t.email === who.email);
        assert.deepStrictEqual([member.role, member.permissions, member.status], ['Client', ['issues.read'], 'active']);
      });
    });
  });
});
