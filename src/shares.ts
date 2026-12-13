// A public link to a video, from the platform's shares service: created with this service's
// token, so it shows as made by wornways, and only for its own files.

export interface Shares {
  /** The link's address. */
  create(fileId: string, expiresInDays: number | null): Promise<string>;
}

export class GraphqlShares implements Shares {
  private readonly url: string;
  private readonly token: string;
  private readonly fetchFn: typeof fetch;

  constructor(url: string, token: string, fetchFn: typeof fetch = fetch) {
    this.url = url;
    this.token = token;
    this.fetchFn = fetchFn;
  }

  async create(fileId: string, expiresInDays: number | null): Promise<string> {
    const response = await this.fetchFn(this.url, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        query: `mutation ($input: CreateShareInput!) {
          createShare(input: $input) { share { url } userErrors { code message } } }`,
        variables: { input: { fileId, expiresInDays } },
      }),
    });
    if (!response.ok) throw new Error(`shares: creating a link failed (${response.status})`);
    const body = (await response.json()) as {
      errors?: Array<{ message: string }>;
      data?: { createShare: { share: { url: string } | null; userErrors: Array<{ message: string }> } };
    };
    const url = body.data?.createShare.share?.url;
    if (!url) {
      const problem = body.errors?.[0]?.message ?? body.data?.createShare.userErrors[0]?.message ?? 'no link';
      throw new Error(`shares: creating a link failed (${problem})`);
    }
    return url;
  }
}
