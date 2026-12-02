import { MongoMemoryServer } from 'mongodb-memory-server';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    mongoUri: string;
  }
}

/** One in-memory MongoDB for the whole run; each worker uses its own database. */
export default async function setup(project: TestProject) {
  // Generous launch timeout: on Windows, antivirus scanning can delay mongod's first start.
  const mongo = await MongoMemoryServer.create({ instance: { launchTimeout: 60_000 } });
  project.provide('mongoUri', mongo.getUri());
  return async () => {
    await mongo.stop();
  };
}
