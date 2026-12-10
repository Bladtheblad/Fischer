// A tiny in-memory stand-in for the MongoDB collections, used only by tests and
// local development. Supports just the operations and query operators the app uses.

const { ObjectId } = require('mongodb');

function same(a, b) {
  if (a instanceof ObjectId || b instanceof ObjectId) return String(a) === String(b);
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  return a === b;
}

function matchesCondition(value, cond) {
  if (cond instanceof ObjectId || cond instanceof Date || cond === null || typeof cond !== 'object') {
    return same(value, cond);
  }
  return Object.entries(cond).every(([op, arg]) => {
    switch (op) {
      case '$gt': return value > arg;
      case '$gte': return value >= arg;
      case '$lt': return value < arg;
      case '$lte': return value <= arg;
      case '$regex': return typeof value === 'string' && new RegExp(arg, cond.$options || '').test(value);
      case '$options': return true;
      default: throw new Error(`fakeDb does not support ${op}`);
    }
  });
}

function matches(doc, filter) {
  return Object.entries(filter).every(([key, cond]) => {
    if (key === '$or') return cond.some((sub) => matches(doc, sub));
    return matchesCondition(doc[key], cond);
  });
}

class FakeCursor {
  constructor(docs) {
    this.docs = docs;
  }

  sort(spec) {
    const keys = Object.entries(spec);
    this.docs.sort((a, b) => {
      for (const [key, dir] of keys) {
        if (a[key] < b[key]) return -dir;
        if (a[key] > b[key]) return dir;
      }
      return 0;
    });
    return this;
  }

  limit(n) {
    this.docs = this.docs.slice(0, n);
    return this;
  }

  async toArray() {
    return this.docs.map((d) => ({ ...d }));
  }
}

class FakeCollection {
  constructor(uniqueFields = []) {
    this.docs = [];
    this.uniqueFields = uniqueFields;
  }

  async insertOne(doc) {
    for (const field of this.uniqueFields) {
      if (this.docs.some((d) => d[field] === doc[field])) {
        const err = new Error(`E11000 duplicate key error: ${field}`);
        err.code = 11000;
        throw err;
      }
    }
    const stored = { _id: new ObjectId(), ...doc };
    this.docs.push(stored);
    return { insertedId: stored._id };
  }

  async findOne(filter) {
    const found = this.docs.find((d) => matches(d, filter));
    return found ? { ...found } : null;
  }

  find(filter = {}) {
    return new FakeCursor(this.docs.filter((d) => matches(d, filter)));
  }

  async updateOne(filter, update) {
    const found = this.docs.find((d) => matches(d, filter));
    if (found && update.$set) Object.assign(found, update.$set);
    return { matchedCount: found ? 1 : 0 };
  }

  async deleteMany(filter) {
    const before = this.docs.length;
    this.docs = this.docs.filter((d) => !matches(d, filter));
    return { deletedCount: before - this.docs.length };
  }

  async deleteOne(filter) {
    const index = this.docs.findIndex((d) => matches(d, filter));
    if (index !== -1) this.docs.splice(index, 1);
    return { deletedCount: index === -1 ? 0 : 1 };
  }
}

function createFakeDb() {
  return {
    users: new FakeCollection(['usernameLower', 'email']),
    sessions: new FakeCollection(['tokenHash']),
    mfaChallenges: new FakeCollection(['tokenHash']),
    pokerSessions: new FakeCollection(),
    trainerHands: new FakeCollection(),
  };
}

module.exports = { createFakeDb };
