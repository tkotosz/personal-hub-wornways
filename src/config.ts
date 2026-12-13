// Settings, from environment variables only (personal-hub's rule).

export type Config = {
  port: number;
  databaseUrl: string;
  /** amqp://…/%2f, written by personal-hub's bin/add-service. */
  brokerUrl: string;
  /** This service's identity towards the platform's services (files, shares). */
  serviceToken: string;
  /** The files service: HTTP for the bytes, GraphQL for restoring. */
  filesUrl: string;
  /** The shares service's GraphQL, for a public link to a video; empty: no sharing. */
  sharesGraphqlUrl: string;
  /** Where the Wornways CLI is (its engine's settings table checks render settings). */
  wornwaysDir: string;
  /** The service's cache volume: the CLI's library, map tiles, downloads; may be emptied. */
  cacheDir: string;
};

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (value === undefined || value === '') throw new Error(`${name} is not set`);
  return value;
}

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    port: Number(env.PORT ?? 8080),
    databaseUrl: required(env, 'DATABASE_URL'),
    brokerUrl: required(env, 'MESSAGE_BROKER_URL'),
    serviceToken: required(env, 'SERVICE_TOKEN'),
    filesUrl: (env.FILES_URL ?? 'http://files:8080').replace(/\/+$/, ''),
    sharesGraphqlUrl: env.SHARES_GRAPHQL_URL ?? 'http://shares:8080/graphql/admin',
    wornwaysDir: env.WORNWAYS_DIR ?? '/opt/wornways',
    cacheDir: env.CACHE_DIR ?? '/cache',
  };
}
