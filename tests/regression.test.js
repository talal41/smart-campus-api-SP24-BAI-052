const request = require('supertest');
const mongoose = require('mongoose');
const app = require('../src/app');
const User = require('../src/models/User');
const ServiceRequest = require('../src/models/ServiceRequest');
const { connectTestDb, clearDb, disconnectTestDb, createUser, tokenFor } = require('./helpers');

let admin, owner, other, record;
const api = '/api/requests';
const auth = (method, path, user) => {
  const call = request(app)[method](path);
  return user ? call.set('Authorization', `Bearer ${tokenFor(user)}`) : call;
};
const valid = { category: 'IT Support', description: 'Campus Wi-Fi is down' };

beforeAll(connectTestDb);
beforeEach(async () => {
  await clearDb();
  [admin, owner, other] = await Promise.all([
    createUser({ email: 'admin@test.edu', role: 'admin' }),
    createUser({ email: 'owner@test.edu' }),
    createUser({ email: 'other@test.edu' }),
  ]);
  record = await ServiceRequest.create({ ...valid, createdBy: owner._id });
});
afterAll(disconnectTestDb);

describe('authentication', () => {
  test('registration creates a student and never returns the stored password hash', async () => {
    const res = await request(app).post('/api/auth/register')
      .send({ name: 'New Student', email: 'new@test.edu', password: 'secret123', role: 'admin' });
    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe('student');
    expect(res.body.user).not.toHaveProperty('password');
    const stored = await User.findOne({ email: 'new@test.edu' });
    expect(stored.password).not.toBe('secret123');
    expect(stored.password).toMatch(/^\$2/);
  });

  test('register validates input and rejects duplicate email', async () => {
    const invalid = await request(app).post('/api/auth/register').send({});
    expect(invalid.status).toBe(400);
    const duplicate = await request(app).post('/api/auth/register')
      .send({ name: 'Duplicate', email: 'owner@test.edu', password: 'secret123' });
    expect(duplicate.status).toBe(409);
  });

  test.each(['admin', 'owner', 'other'])('login and me hide the password for %s', async role => {
    const user = { admin, owner, other }[role];
    const login = await request(app).post('/api/auth/login')
      .send({ email: user.email, password: 'Passw0rd!' });
    expect(login.status).toBe(200);
    expect(login.body.user).not.toHaveProperty('password');
    expect(login.body.token).toEqual(expect.any(String));
    const me = await request(app).get('/api/auth/me')
      .set('Authorization', `Bearer ${login.body.token}`);
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe(user.email);
    expect(me.body.user).not.toHaveProperty('password');
  });

  test('login rejects bad credentials and incomplete input', async () => {
    expect((await request(app).post('/api/auth/login').send({})).status).toBe(400);
    expect((await request(app).post('/api/auth/login')
      .send({ email: owner.email, password: 'incorrect' })).status).toBe(401);
  });

  test('me rejects missing and invalid tokens', async () => {
    expect((await request(app).get('/api/auth/me')).status).toBe(401);
    expect((await request(app).get('/api/auth/me')
      .set('Authorization', 'Bearer malformed')).status).toBe(401);
  });
});

describe('request access and validation', () => {
  test.each([
    ['post', ''], ['get', ''], ['get', '/:id'], ['put', '/:id'],
    ['patch', '/:id/status'], ['patch', '/:id/assign'], ['delete', '/:id'],
    ['get', '/stats/unresolved-by-category'],
  ])('%s %s requires authentication', async (method, path) => {
    const res = await auth(method, api + path.replace(':id', record.id));
    expect(res.status).toBe(401);
  });

  test.each(['admin', 'owner', 'other'])('%s can create a request for themselves', async role => {
    const user = { admin, owner, other }[role];
    const res = await auth('post', api, user).send({
      ...valid, status: 'Closed', createdBy: other.id,
    });
    expect(res.status).toBe(201);
    expect(res.body.request).toMatchObject({ createdBy: user.id, status: 'Submitted', priority: 'Medium' });
  });

  test.each([{}, { category: 'Invalid', description: 'valid text' },
    { category: 'IT Support', description: 'a' },
    { ...valid, priority: 'Urgent' },
    { ...valid, description: 'x'.repeat(1001) },
  ])('create rejects invalid fields %#', async body => {
    const res = await auth('post', api, owner).send(body);
    expect(res.status).toBe(400);
    expect(res.body.message).toEqual(expect.any(String));
    expect(res.body).not.toHaveProperty('stack');
  });

  test('listing scopes students and preserves filters and pagination', async () => {
    await ServiceRequest.create({ createdBy: other._id, category: 'Library', description: 'Need a book' });
    const a = await auth('get', api, admin);
    const o = await auth('get', api, owner);
    const s = await auth('get', api, other);
    expect(a.body.total).toBe(2);
    expect(o.body.data.map(item => item._id)).toEqual([record.id]);
    expect(s.body.total).toBe(1);
    expect(s.body.data[0].createdBy).toBe(other.id);
    const paged = await auth('get', api + '?status=Submitted&page=2&limit=1', admin);
    expect(paged.body).toMatchObject({ total: 2, page: 2, limit: 1 });
    expect(paged.body.data).toHaveLength(1);
    expect((await auth('get', api + '?category=Library', admin)).body.total).toBe(1);
    expect((await auth('get', api + '?limit=500', admin)).body.limit).toBe(50);
    expect((await auth('get', api + '?status=Unknown', admin)).status).toBe(400);
    expect((await auth('get', api + '?category=Unknown', admin)).status).toBe(400);
  });

  test('detail is accessible by owner and admin only', async () => {
    expect((await auth('get', api + '/' + record.id, owner)).status).toBe(200);
    expect((await auth('get', api + '/' + record.id, admin)).status).toBe(200);
    expect((await auth('get', api + '/' + record.id, other)).status).toBe(403);
  });

  test('update allows owner and admin but not another student', async () => {
    const path = api + '/' + record.id;
    const edit = { priority: 'High', status: 'Closed' };
    expect((await auth('put', path, other).send(edit)).status).toBe(403);
    const updated = await auth('put', path, owner).send(edit);
    expect(updated.status).toBe(200);
    expect(updated.body.request).toMatchObject({ priority: 'High', status: 'Submitted' });
    expect((await auth('put', path, owner).send({ priority: 'Invalid' })).status).toBe(400);
    expect((await auth('put', path, owner).send({ description: 'x'.repeat(1001) })).status).toBe(400);
    await ServiceRequest.findByIdAndUpdate(record.id, { status: 'Assigned' });
    expect((await auth('put', path, owner).send(edit)).status).toBe(409);
    expect((await auth('put', path, admin).send(edit)).status).toBe(200);
  });

  test('delete enforces ownership and submitted-only restriction', async () => {
    const path = api + '/' + record.id;
    expect((await auth('delete', path, other)).status).toBe(403);
    expect((await auth('delete', path, owner)).status).toBe(204);
    expect(await ServiceRequest.findById(record.id)).toBeNull();
    const assigned = await ServiceRequest.create({ ...valid, createdBy: owner._id, status: 'Assigned' });
    expect((await auth('delete', api + '/' + assigned.id, owner)).status).toBe(409);
    expect((await auth('delete', api + '/' + assigned.id, admin)).status).toBe(204);
  });

  test.each([
    ['get', '', undefined], ['put', '', { priority: 'Low' }],
    ['patch', '/status', { status: 'Assigned' }],
    ['patch', '/assign', { assignedTo: 'IT Helpdesk' }],
    ['delete', '', undefined],
  ])('%s rejects malformed and nonexistent request IDs', async (method, suffix, body) => {
    for (const [id, status] of [['invalid-id', 400], [String(new mongoose.Types.ObjectId()), 404]]) {
      let call = auth(method, api + '/' + id + suffix, admin);
      if (body) call = call.send(body);
      const res = await call;
      expect(res.status).toBe(status);
      expect(res.body.message).toEqual(expect.any(String));
      expect(res.body).not.toHaveProperty('stack');
    }
  });
});

describe('administrator operations', () => {
  test.each(['owner', 'other'])('student %s cannot assign, change status or read stats', async role => {
    const user = { owner, other }[role];
    expect((await auth('patch', api + '/' + record.id + '/assign', user)
      .send({ assignedTo: 'IT' })).status).toBe(403);
    expect((await auth('patch', api + '/' + record.id + '/status', user)
      .send({ status: 'Assigned' })).status).toBe(403);
    expect((await auth('get', api + '/stats/unresolved-by-category', user)).status).toBe(403);
    expect((await ServiceRequest.findById(record.id)).status).toBe('Submitted');
  });

  test('assignment and status progression permit only one step forward', async () => {
    const statusPath = api + '/' + record.id + '/status';
    const assignPath = api + '/' + record.id + '/assign';
    for (const value of ['Submitted', 'Resolved', 'Closed', 'Invalid']) {
      expect((await auth('patch', statusPath, admin).send({ status: value })).status).toBe(400);
    }
    expect((await auth('patch', statusPath, admin).send({})).status).toBe(400);
    expect((await auth('patch', assignPath, admin).send({ assignedTo: ' ' })).status).toBe(400);
    const assigned = await auth('patch', assignPath, admin).send({ assignedTo: 'IT Desk' });
    expect(assigned.status).toBe(200);
    expect(assigned.body.request).toMatchObject({ status: 'Assigned', assignedTo: 'IT Desk' });
    expect((await auth('patch', assignPath, admin).send({ assignedTo: 'Other' })).status).toBe(400);
    for (const value of ['In Progress', 'Resolved', 'Closed']) {
      const res = await auth('patch', statusPath, admin).send({ status: value });
      expect(res.status).toBe(200);
      expect(res.body.request.status).toBe(value);
    }
    expect((await auth('patch', statusPath, admin).send({ status: 'Resolved' })).status).toBe(400);
  });

  test('unresolved stats equal the open documents in MongoDB, sorted by category', async () => {
    await ServiceRequest.insertMany([
      { ...valid, createdBy: owner._id, status: 'Closed' },
      { ...valid, createdBy: other._id, status: 'Resolved' },
      { ...valid, createdBy: other._id, status: 'Assigned' },
      { category: 'Library', description: 'Need journal access', createdBy: other._id, status: 'In Progress' },
      { category: 'Facilities', description: 'Replace broken light', createdBy: owner._id, status: 'Closed' },
    ]);
    const res = await auth('get', api + '/stats/unresolved-by-category', admin);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ data: [{ category: 'IT Support', count: 2 }, { category: 'Library', count: 1 }] });
    const openRows = await ServiceRequest.find({ status: { $in: ['Submitted', 'Assigned', 'In Progress'] } });
    expect(res.body.data.reduce((total, entry) => total + entry.count, 0)).toBe(openRows.length);
  });

  test('the email schema has only one unique index', () => {
    const indexes = User.schema.indexes().filter(([fields]) => fields.email === 1);
    expect(indexes).toHaveLength(1);
    expect(indexes[0][1].unique).toBe(true);
  });
});
