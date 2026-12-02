import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, inject } from 'vitest';
import { setPasswordHashCostForTests } from '../src/lib/password.js';
import { clearTestKeys, closeTestRedis } from './redis.js';
// Registers every model so their indexes exist before tests run.
import '../src/app.js';

setPasswordHashCostForTests(2 ** 10);

beforeAll(async () => {
  const workerId = process.env.VITEST_POOL_ID ?? '0';
  await mongoose.connect(inject('mongoUri'), { dbName: `gatepass-test-${workerId}` });
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
});

beforeEach(async () => {
  const collections = await mongoose.connection.db!.collections();
  await Promise.all(collections.map((collection) => collection.deleteMany({})));
  await clearTestKeys();
});

afterAll(async () => {
  await mongoose.disconnect();
  await closeTestRedis();
});
