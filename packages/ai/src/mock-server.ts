import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface MockAiServerOptions {
  port?: number;
  host?: string;
  requireApiKey?: string;
  rejectTools?: boolean;
  customReplyBuilder?: (messages: Array<{ role: string; content?: string }>) => string;
}

export interface StartedMockAiServer {
  baseUrl: string;
  port: number;
  requestLog: Array<{ method: string; url: string; body: unknown }>;
  close: () => Promise<void>;
}

/**
 * Starts a local OpenAI-compatible mock server supporting:
 * - GET /v1/models
 * - POST /v1/chat/completions (streaming SSE & JSON, plus tool-calling rounds)
 * - POST /v1/embeddings
 */
export async function startMockOpenAiServer(
  options: MockAiServerOptions = {}
): Promise<StartedMockAiServer> {
  const requestLog: Array<{ method: string; url: string; body: unknown }> = [];

  const server = http.createServer((req, res) => {
    const url = req.url || '/';
    const method = req.method || 'GET';

    // Optional Bearer auth check
    if (options.requireApiKey) {
      const auth = req.headers.authorization || '';
      if (auth !== `Bearer ${options.requireApiKey}`) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            error: { message: 'Invalid API key provided', type: 'invalid_request_error' },
          })
        );
        return;
      }
    }

    const bodyChunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => bodyChunks.push(chunk));
    req.on('end', () => {
      const rawText = Buffer.concat(bodyChunks).toString('utf8');
      let parsedBody: Record<string, unknown> = {};
      if (rawText) {
        try {
          parsedBody = JSON.parse(rawText) as Record<string, unknown>;
        } catch {
          parsedBody = {};
        }
      }
      requestLog.push({ method, url, body: parsedBody });

      if (method === 'GET' && url.endsWith('/models')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            object: 'list',
            data: [
              { id: 'studyshelf-mock-chat', object: 'model' },
              { id: 'studyshelf-mock-fast', object: 'model' },
              { id: 'studyshelf-mock-embed', object: 'model' },
            ],
          })
        );
        return;
      }

      if (method === 'POST' && url.endsWith('/embeddings')) {
        const inputs = Array.isArray(parsedBody.input)
          ? (parsedBody.input as string[])
          : [String(parsedBody.input || '')];
        const data = inputs.map((text, index) => {
          // Deterministic lightweight 16-dim unit vector from token hashes
          const vec = new Array<number>(16).fill(0);
          for (let i = 0; i < text.length; i++) {
            vec[i % 16] += (text.charCodeAt(i) % 13) - 6;
          }
          const norm = Math.sqrt(vec.reduce((acc, v) => acc + v * v, 0)) || 1;
          return {
            object: 'embedding',
            index,
            embedding: vec.map((v) => Number((v / norm).toFixed(5))),
          };
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ object: 'list', data }));
        return;
      }

      if (method === 'POST' && url.endsWith('/chat/completions')) {
        const tools = parsedBody.tools as Array<{ function?: { name?: string } }> | undefined;
        if (options.rejectTools && tools && tools.length > 0) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              error: { message: 'This model does not support tool calling / functions.' },
            })
          );
          return;
        }

        const messages = (parsedBody.messages || []) as Array<{
          role: string;
          content?: string;
        }>;
        const hasToolResult = messages.some((m) => m.role === 'tool');
        const lastUser =
          [...messages].reverse().find((m) => m.role === 'user')?.content || '';

        // If tools are provided, hasn't run a tool yet, and user asks to search/compare, trigger search_library tool!
        if (
          tools &&
          tools.length > 0 &&
          !hasToolResult &&
          /tool|compare|across|find|search/i.test(lastUser)
        ) {
          const toolCallId = 'call_mock_search_1';
          const qMatch = lastUser.match(/about\s+([a-z0-9_-]+)/i);
          const queryTerm = qMatch ? qMatch[1] : lastUser.slice(0, 40);

          if (parsedBody.stream) {
            res.writeHead(200, {
              'Content-Type': 'text/event-stream',
              'Cache-Control': 'no-cache',
              Connection: 'keep-alive',
            });
            res.write(
              `data: ${JSON.stringify({
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: toolCallId,
                          type: 'function',
                          function: {
                            name: 'search_library',
                            arguments: JSON.stringify({ query: queryTerm }),
                          },
                        },
                      ],
                    },
                  },
                ],
              })}\n\n`
            );
            res.write('data: [DONE]\n\n');
            res.end();
            return;
          }

          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              choices: [
                {
                  message: {
                    role: 'assistant',
                    content: null,
                    tool_calls: [
                      {
                        id: toolCallId,
                        type: 'function',
                        function: {
                          name: 'search_library',
                          arguments: JSON.stringify({ query: queryTerm }),
                        },
                      },
                    ],
                  },
                },
              ],
            })
          );
          return;
        }

        // Synthesize grounded answer citing <source> blocks present in messages
        let reply: string;
        if (options.customReplyBuilder) {
          reply = options.customReplyBuilder(messages);
        } else {
          const allText = messages.map((m) => m.content || '').join('\n');
          const sourceMatches = Array.from(
            allText.matchAll(
              /<source[^>]*meeting="W(\d+)"[^>]*kind="(Slide|Page)"[^>]*page="(\d+)"[^>]*file="([^"]+)"[^>]*>([\s\S]*?)<\/source>/g
            )
          );

          if (lastUser.trim() === 'Reply with OK.') {
            reply = 'OK';
          } else if (/flashcard/i.test(lastUser)) {
            const firstCite = sourceMatches[0]
              ? `[W${sourceMatches[0][1]} · ${sourceMatches[0][2]} ${sourceMatches[0][3]} · ${sourceMatches[0][4]}]`
              : '';
            reply = JSON.stringify([
              {
                front: 'What is the main goal of Third Normal Form (3NF)?',
                back: `Eliminate transitive functional dependencies to prevent update anomalies ${firstCite}`.trim(),
              },
              {
                front: 'How does BCNF strengthen 3NF?',
                back: `Every determinant in a non-trivial functional dependency must be a superkey ${firstCite}`.trim(),
              },
            ]);
          } else if (sourceMatches.length > 0) {
            const citationsAndPoints = sourceMatches.slice(0, 3).map((m) => {
              const snippet = m[5]
                .replace(/\s+/g, ' ')
                .trim()
                .slice(0, 140);
              return `- ${snippet} [W${m[1]} · ${m[2]} ${m[3]} · ${m[4]}]`;
            });
            reply = `### Study Summary\n\nBased on your course materials:\n\n${citationsAndPoints.join(
              '\n'
            )}\n\n**Self-Check Questions:**\n1. Can you explain the core principle shown above in your own words?\n2. How does this connect to adjacent weeks?\n3. What edge case should you watch out for?`;
          } else {
            reply =
              'Your uploaded course materials in this scope do not mention that topic directly. (General knowledge, not from your materials): Try broadening the scope to **Whole course** or uploading the relevant lecture slides.';
          }
        }

        if (parsedBody.stream) {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
          });

          // Split into realistic token chunks
          const words = reply.split(/(?=\s)/);
          for (const w of words) {
            res.write(
              `data: ${JSON.stringify({
                choices: [{ delta: { content: w } }],
              })}\n\n`
            );
          }
          res.write(
            `data: ${JSON.stringify({
              choices: [{ delta: {} }],
              usage: {
                prompt_tokens: 180,
                completion_tokens: words.length,
                total_tokens: 180 + words.length,
              },
            })}\n\n`
          );
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [{ message: { role: 'assistant', content: reply } }],
            usage: { prompt_tokens: 120, completion_tokens: 40, total_tokens: 160 },
          })
        );
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: `Unknown route ${method} ${url}` } }));
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(options.port ?? 0, options.host ?? '127.0.0.1', () => resolve());
  });

  const addr = server.address() as AddressInfo;
  return {
    port: addr.port,
    baseUrl: `http://127.0.0.1:${addr.port}/v1`,
    requestLog,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
