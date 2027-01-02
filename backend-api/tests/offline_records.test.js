const request = require('supertest');
const mongoose = require('mongoose');
const assert = require('assert');
const { clearDb, withCsrf } = require('./testUtils');
const { ID_TAKEN_CODE } = require('../utils/clientId');

process.env.NODE_ENV = process.env.NODE_ENV || 'test';

// What the desktop app relies on to check in spaces, systems and tasks, and to
// save a full copy of them and of the templates.
describe('Offline spaces, systems, tasks and templates', function () {
  this.timeout(30000);
  let app;
  let token;
  let projectId;

  before(async () => {
    if (!process.env.MONGODB_URI || !String(process.env.MONGODB_URI).startsWith('mongodb')) {
      process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/test';
    }
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
    try { delete require.cache[require.resolve('../index')]; } catch (e) { /* ignore */ }
    app = require('../index.js');
    const deadline = Date.now() + 10000;
    while (mongoose.connection.readyState !== 1 && Date.now() < deadline) {
      // eslint-disable-next-line no-await-in-loop
      await new Promise((r) => setTimeout(r, 100));
    }
    if (mongoose.connection.readyState !== 1) throw new Error('Failed to connect to mongo');
  });

  after(async () => {
    try { await mongoose.disconnect(); } catch (e) { /* ignore */ }
  });

  const call = (method, url) => withCsrf(request(app)[method](url)).set('Authorization', `Bearer ${token}`);
  const newProject = async (name) => String((await call('post', '/api/projects').send({ name, client: 'C' })).body._id);

  beforeEach(async () => {
    await clearDb();
    const reg = await withCsrf(request(app).post('/api/users/register'))
      .send({ email: 'rec@example.com', password: 'password123', firstName: 'R', lastName: 'E', company: 'TestCo' });
    token = reg.body.accessToken;
    projectId = await newProject('Records');
    await mongoose.connection.collection('projects').updateOne({ _id: new mongoose.Types.ObjectId(projectId) }, { $set: { subscriptionTier: 'premium' } });
  });

  const KINDS = [
    ['spaces', (p) => ({ project: p, title: 'One', type: 'Room' }), 'title'],
    ['systems', (p) => ({ projectId: p, name: 'One' }), 'name'],
    ['tasks', (p) => ({ projectId: p, name: 'One' }), 'name'],
  ];

  for (const [kind, body, field] of KINDS) {
    it(`${kind}: the same new record sent twice is saved once`, async () => {
      const _id = new mongoose.Types.ObjectId().toString();
      const first = await call('post', `/api/${kind}`).send({ ...body(projectId), _id });
      assert.strictEqual(first.status, 201, JSON.stringify(first.body));
      assert.strictEqual(String(first.body._id), _id);
      const again = await call('post', `/api/${kind}`).send({ ...body(projectId), _id, [field]: 'Two' });
      assert.strictEqual(again.status, 200, JSON.stringify(again.body));
      assert.strictEqual(again.body[field], 'One');
      assert.strictEqual(await mongoose.connection.collection(kind).countDocuments({}), 1);

      const other = await newProject('Other');
      await mongoose.connection.collection('projects').updateOne({ _id: new mongoose.Types.ObjectId(other) }, { $set: { subscriptionTier: 'premium' } });
      const taken = await call('post', `/api/${kind}`).send({ ...body(other), _id });
      assert.strictEqual(taken.status, 409, JSON.stringify(taken.body));
      assert.strictEqual(taken.body.code, ID_TAKEN_CODE);
    });
  }

  for (const [kind, body, field] of KINDS.slice(0, 2)) {
    it(`${kind}: refuses an edit of an older version only when asked to check`, async () => {
      const { body: made } = await call('post', `/api/${kind}`).send(body(projectId));
      const url = `/api/${kind}/${made._id}`;
      const one = await call('patch', url).send({ [field]: 'A', expectedVersion: made.__v });
      assert.strictEqual(one.status, 200, JSON.stringify(one.body));
      const stale = await call('patch', url).send({ [field]: 'B', expectedVersion: made.__v });
      assert.strictEqual(stale.status, 409, JSON.stringify(stale.body));
      // Pages that send the whole record back, with its old version, still save.
      const page = await call('patch', url).send({ ...made, [field]: 'C' });
      assert.strictEqual(page.status, 200, JSON.stringify(page.body));
      assert.strictEqual(page.body[field], 'C');
    });
  }

  it('gives the full records for the local copy when asked', async () => {
    await call('post', '/api/spaces').send({ ...KINDS[0][1](projectId), attributes: [{ key: 'k', value: 'v' }] });
    const list = async (q) => (await call('get', `/api/spaces/project/${projectId}${q}`)).body.items[0];
    assert.strictEqual((await list('')).attributes, undefined);
    const full = await list('?includeDetails=1');
    assert.strictEqual(full.attributes[0].value, 'v');
    assert.strictEqual(typeof full.__v, 'number');
    assert.strictEqual(full.logs, undefined);

    const made = await call('post', '/api/templates').send({ projectId, tag: 'T', title: 'T', type: 'Pump', checklists: [{ title: 'C', questions: [] }] });
    assert.strictEqual(made.status, 201, JSON.stringify(made.body));
    const templates = (await call('get', `/api/templates/project/${projectId}?includeDetails=1`)).body;
    assert.strictEqual(templates[0].checklists.length, 1, JSON.stringify(templates[0]));
  });

  it('does not let uploads that never finished use up the photo limit', async () => {
    const settings = {
      DOCS_BLOB_CONTAINER: 'test',
      AZURE_STORAGE_CONNECTION_STRING: `DefaultEndpointsProtocol=https;AccountName=test;AccountKey=${Buffer.from('test').toString('base64')};EndpointSuffix=core.windows.net`,
    };
    const before = Object.keys(settings).map((k) => [k, process.env[k]]);
    Object.assign(process.env, settings);
    try {
      const docs = `/api/projects/${projectId}/docs`;
      let parentId = null;
      for (const name of ['Photos', 'Template', new mongoose.Types.ObjectId().toString()]) {
        // eslint-disable-next-line no-await-in-loop
        parentId = (await call('post', `${docs}/folders`).send({ parentId, name })).body.folder.id;
      }
      const ask = async () => (await call('post', `${docs}/files/request-upload`).send({ folderId: parentId, filename: 'a.jpg', contentType: 'image/jpeg', sizeBytes: 5 })).status;
      // eslint-disable-next-line no-await-in-loop
      for (let i = 0; i < 16; i++) assert.strictEqual(await ask(), 201);
      assert.strictEqual(await ask(), 409, 'uploads under way count');
      const files = mongoose.connection.collection(mongoose.model('DocFile').collection.name);
      await files.updateMany({}, { $set: { createdAt: new Date(Date.now() - 11 * 60 * 1000) } });
      assert.strictEqual(await ask(), 201, 'abandoned uploads do not');
      await files.updateMany({}, { $set: { status: 'ready' } });
      assert.strictEqual(await ask(), 409, 'finished ones do');
    } finally {
      for (const [k, v] of before) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
  });

  it('the issue list says how many photos and comments each issue has', async () => {
    const make = async (title) => String((await call('post', '/api/issues').send({ projectId, title, description: 'd', type: 'Deficiency' })).body._id);
    const [busy, quiet] = [await make('Busy'), await make('Quiet')];
    const said = await call('patch', `/api/issues/${busy}`).send({ comments: [{ text: 'one' }, { text: 'two' }] });
    assert.strictEqual(said.status, 200, JSON.stringify(said.body));
    let parentId = null;
    for (const name of ['Photos', 'Issue', busy]) {
      // eslint-disable-next-line no-await-in-loop
      parentId = (await call('post', `/api/projects/${projectId}/docs/folders`).send({ parentId, name })).body.folder.id;
    }
    const DocFile = mongoose.model('DocFile');
    const file = (status, contentType = 'image/jpeg') => ({ orgId: projectId, projectId, folderId: parentId, originalName: `${Math.random()}`, blobName: 'b', contentType, sizeBytes: 1, status, createdBy: new mongoose.Types.ObjectId() });
    await DocFile.create([file('ready'), file('ready'), file('ready'), file('pending'), file('deleted'), file('ready', 'application/pdf')]);

    const { body } = await call('get', `/api/issues?projectId=${projectId}`);
    const of = (id) => { const i = body.items.find((x) => x._id === id); return [i.docsPhotosCount, i.commentsCount, i.comments]; };
    assert.deepStrictEqual(of(busy), [3, 2, undefined]);
    assert.deepStrictEqual(of(quiet), [0, 0, undefined]);
    assert.strictEqual((await call('get', `/api/issues/${busy}`)).body.docsPhotosCount, 3, 'the issue itself agrees');
  });
});
