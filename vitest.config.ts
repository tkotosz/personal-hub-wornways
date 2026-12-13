import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Resolve packages as Node does at run time (no "development" condition): graphql 17 has a
  // development build, and @apollo/subgraph, loaded by Node itself, gets the normal one; two
  // copies of graphql cannot share a schema.
  ssr: { resolve: { conditions: ['module', 'node', 'production'] } },
  test: {
    // The database tests share one database and empty it before each test.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
