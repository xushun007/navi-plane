import { once } from "node:events";
import { createServer } from "node:http";
import { expect, it, vi } from "vitest";
import { type E2BConfig, sandboxScope } from "../../apps/agent-server/src/sandbox/config.ts";
import { checkE2B, createE2B, manageE2B } from "../../apps/agent-server/src/sandbox/e2b.ts";

type Call = { request: string; authenticated: boolean; body: unknown };

// Exercise the installed SDK over loopback, including its URL selection, headers,
// timeout conversion and retry behavior. No model or cloud account is needed.
async function withApi(test: (config: E2BConfig, calls: Call[]) => Promise<void>, status = 201) {
  const calls: Call[] = [];
  const apiKey = "unit-test-key";
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    calls.push({
      request: `${req.method} ${req.url}`,
      authenticated: req.headers["x-api-key"] === apiKey,
      body: raw ? JSON.parse(raw) : null,
    });
    if (req.method === "GET" && req.url === "/sandboxes/sb-unit" && status === 201) {
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          sandboxID: "sb-unit",
          metadata: { naviSession: "owned" },
          state: "running",
          cpuCount: 2,
          memoryMB: 2048,
          startedAt: new Date().toISOString(),
          envdVersion: "0.5.1",
        }),
      );
      return;
    }
    if (req.method === "GET") {
      res
        .writeHead(status, { "Content-Type": "application/json" })
        .end(JSON.stringify(status === 200 ? [] : { code: status, message: "api key is invalid" }));
      return;
    }
    if (req.url !== "/v2/sandboxes") return res.writeHead(204).end();
    const body =
      status === 201
        ? {
            sandboxID: "sb-unit",
            envdVersion: "0.5.1",
            envdAccessToken: "test-envd",
            trafficAccessToken: "test-traffic",
          }
        : {
            code: status,
            message: status === 403 ? "storage mount permission denied" : "unavailable",
          };
    res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const addr = server.address();
    if (!addr || typeof addr === "string") throw Error("Missing test port");
    vi.stubEnv("E2B_SANDBOX_URL", undefined);
    await test(
      {
        apiUrl: `http://127.0.0.1:${addr.port}`,
        apiKey,
        domain: "sandbox.test",
        template: "code-interpreter-v1",
        idleSeconds: 900,
        maxConcurrent: 3,
        allowInternet: false,
      },
      calls,
    );
  } finally {
    vi.unstubAllEnvs();
    server.close();
  }
}

it("creates a private sandbox, renews its TTL in seconds and releases it via the E2B SDK", async () => {
  await withApi(async (config, calls) => {
    const guest = await createE2B(config);
    try {
      await guest.renew(120, new AbortController().signal);
    } finally {
      await guest.close();
    }
    expect(calls).toEqual([
      {
        request: "POST /v2/sandboxes",
        authenticated: true,
        body: expect.objectContaining({
          templateID: config.template,
          timeout: 900,
          network: expect.objectContaining({ allowPublicTraffic: false, denyOut: ["0.0.0.0/0"] }),
        }),
      },
      { request: "POST /sandboxes/sb-unit/timeout", authenticated: true, body: { timeout: 120 } },
      { request: "DELETE /sandboxes/sb-unit", authenticated: true, body: null },
    ]);
    expect(calls[0].body).not.toHaveProperty("envVars");
  });
});
it("does not replay a failed create request", async () => {
  await withApi(async (config, calls) => {
    await expect(createE2B(config)).rejects.toThrow();
    expect(calls.map((call) => call.request)).toEqual(["POST /v2/sandboxes"]);
  }, 503);
});
it("rejects an ambient SDK sandbox URL override before provisioning", async () => {
  await withApi(async (config, calls) => {
    vi.stubEnv("E2B_SANDBOX_URL", "https://example.invalid");
    await expect(createE2B(config)).rejects.toThrow();
    expect(calls).toEqual([]);
  });
});

it("keeps ingress private and denies internal destinations when public egress is enabled", async () => {
  await withApi(async (config, calls) => {
    const guest = await createE2B({ ...config, allowInternet: true });
    await guest.close();
    expect(calls[0].body).toMatchObject({
      network: {
        allowPublicTraffic: false,
        denyOut: expect.arrayContaining([
          "10.0.0.0/8",
          "172.16.0.0/12",
          "192.168.0.0/16",
          "169.254.0.0/16",
          "100.64.0.0/10",
        ]),
      },
    });
    expect(calls[0].body).not.toMatchObject({
      network: { denyOut: expect.arrayContaining(["0.0.0.0/0"]) },
    });
  });
});

it("checks credentials against the selected endpoint without creating a guest", async () => {
  for (const status of [200, 401]) {
    await withApi(async (config, calls) => {
      expect(await checkE2B(config)).toBe(status === 200 ? "ready" : "unauthorized");
      expect(calls).toHaveLength(1);
      expect(calls[0].request).toMatch(/^GET \/v2\/sandboxes/);
      expect(calls[0].authenticated).toBe(true);
    }, status);
  }
});

it("reports rejected credentials without the provider response", async () => {
  await withApi(async (config) => {
    await expect(createE2B(config)).rejects.toMatchObject({ reason: "auth" });
  }, 401);
});

it("rejects mismatched cloud credentials before even a not-found lookup", async () => {
  await withApi(async (config, calls) => {
    const binding = {
      id: "sb-unit",
      sessionId: "owned",
      target: {
        model: "cloud",
        ref: "b".repeat(64),
        sandbox: true,
        cloud: { allowInternet: false },
      },
    };
    const foreign = sandboxScope({ ...config, apiKey: "unrelated" });
    for (const action of ["inspect", "pause", "resume", "destroy"] as const) {
      await expect(
        manageE2B(config, { ...binding, action, sandboxScope: foreign }),
      ).rejects.toThrow("ownership");
      if (action !== "inspect")
        await expect(manageE2B(config, { ...binding, action })).rejects.toThrow("ownership");
    }
    expect(calls).toHaveLength(0);
    await expect(
      manageE2B(config, { ...binding, action: "inspect", sandboxScope: sandboxScope(config) }),
    ).resolves.toMatchObject({ state: "released" });
    expect(calls).toHaveLength(1);
  }, 404);
});

it("checks provider metadata before reconnecting or destroying a session guest", async () => {
  await withApi(async (config, calls) => {
    const binding = { sessionId: "owned", report: vi.fn() };
    const guest = await createE2B(config, binding);
    expect(calls[0].body).toMatchObject({ autoPause: true, metadata: { naviSession: "owned" } });
    expect(guest.info).toMatchObject({ id: "sb-unit", state: "running", cpu: 2, memoryMB: 2048 });
    const target = {
      model: "cloud",
      ref: "b".repeat(64),
      sandbox: true,
      cloud: { allowInternet: false },
    };
    await expect(
      createE2B(config, { ...binding, sessionId: "different", id: "sb-unit" }),
    ).rejects.toThrow("ownership");
    await expect(
      manageE2B(config, {
        sandboxScope: sandboxScope(config),
        id: "sb-unit",
        sessionId: "different",
        action: "destroy",
        target,
      }),
    ).rejects.toThrow("ownership");
    expect(calls.slice(1).every((call) => call.request === "GET /sandboxes/sb-unit")).toBe(true);
    expect(
      (
        await manageE2B(config, {
          sandboxScope: sandboxScope(config),
          id: "sb-unit",
          sessionId: "owned",
          action: "destroy",
          target,
        })
      ).state,
    ).toBe("released");
    expect(calls.at(-1)?.request).toBe("DELETE /sandboxes/sb-unit");
  });
});

it("sends exact domain exceptions with a deny-all baseline and private ingress", async () => {
  await withApi(async (config, calls) => {
    const guest = await createE2B({ ...config, allowedDomains: ["github.com", "pypi.org"] });
    await guest.close();
    expect(calls[0].body).toMatchObject({
      network: {
        allowPublicTraffic: false,
        denyOut: ["0.0.0.0/0"],
        allowOut: ["github.com", "pypi.org"],
      },
    });
  });
});

const storage = {
  accessPoint: "ap-test.fs-test.cn-hangzhou.nas.aliyuncs.com:/",
  role: "acs:ram::1234567890123456:role/navi",
  vpcId: "vpc-test",
  securityGroupId: "sg-test",
  vSwitchId: "vsw-test",
};

it("does not allocate a replacement mount while the control plane still knows the old ID", async () => {
  await withApi(async (config, calls) => {
    const report = vi.fn();
    await expect(
      createE2B(
        { ...config, agenticFS: storage },
        {
          id: "sb-unit",
          sessionId: crypto.randomUUID(),
          report,
        },
      ),
    ).rejects.toMatchObject({ reason: "create" });
    expect(calls.map((call) => call.request)).toEqual(["GET /sandboxes/sb-unit"]);
    expect(report).not.toHaveBeenCalled();
  }, 404);
});

it("sends AgenticFS metadata to E2B for a single session and refuses an unbound mount", async () => {
  await withApi(async (config, calls) => {
    const opts = { ...config, agenticFS: storage };
    await expect(createE2B(opts)).rejects.toThrow();
    expect(calls).toHaveLength(0);
    for (const suffix of ["1", "2"]) {
      const sessionId = `181a72da-34b5-42a4-b22c-3b03b0a0d26${suffix}`;
      const index = calls.length;
      // Reject the fixture's mismatched ownership even when the create call succeeded.
      await expect(createE2B(opts, { sessionId, report: vi.fn() })).rejects.toThrow("ownership");
      expect(calls[index].body).toMatchObject({
        metadata: {
          naviSession: sessionId,
          "fc.sandbox.storage.agenticfs": JSON.stringify({
            userID: 1000,
            groupID: 1000,
            mountPoints: [
              {
                serverAddr: storage.accessPoint + sessionId.replaceAll("-", ""),
                mountDir: "/work",
              },
            ],
          }),
          "fc.sandbox.network.vpc": JSON.stringify({
            vpcId: "vpc-test",
            securityGroupId: "sg-test",
            vSwitchIds: ["vsw-test"],
          }),
          "fc.sandbox.auth.role": storage.role,
        },
      });
    }
  });
});

it("sends a named Volume only for a bound guest and fails closed on mount denial", async () => {
  await withApi(async (config, calls) => {
    const opts = { ...config, agenticFS: { volume: "test-fs" } };
    await expect(createE2B(opts)).rejects.toThrow();
    await expect(createE2B(opts, { sessionId: "not-an-id", report: vi.fn() })).rejects.toThrow();
    expect(calls).toHaveLength(0);
    const sessionId = "181a72da-34b5-42a4-b22c-3b03b0a0d263";
    await expect(createE2B(opts, { sessionId, report: vi.fn() })).rejects.toMatchObject({
      reason: "mount_denied",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].body).toMatchObject({
      volumeMounts: [{ name: "test-fs", path: "/mnt/navi/volume" }],
      metadata: { naviSession: sessionId },
    });
    expect(JSON.stringify(calls[0].body)).not.toContain("fc.sandbox.storage.agenticfs");
  }, 403);
});

it("keeps the default egress deny rule and scopes the storage exception to one address", async () => {
  await withApi(async (config, calls) => {
    for (const domains of [[], ["github.com"]]) {
      const opts = {
        ...config,
        allowedDomains: domains.length ? domains : undefined,
        agenticFS: { volume: "test-fs", endpointIp: "10.1.2.3" },
      };
      await expect(
        createE2B(opts, { sessionId: "181a72da-34b5-42a4-b22c-3b03b0a0d263", report: vi.fn() }),
      ).rejects.toThrow();
      expect(calls.at(-1)?.body).toMatchObject({
        network: {
          allowPublicTraffic: false,
          allowOut: [...domains, "10.1.2.3/32"],
          denyOut: ["0.0.0.0/0"],
        },
      });
    }
  }, 403);
});

it("routes the SDK through the host HTTPS proxy unless the API is excluded", async () => {
  const proxy = createServer();
  let tunnels = 0;
  proxy.on("connect", (_req, socket) => {
    tunnels++;
    socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  try {
    const addr = proxy.address();
    if (!addr || typeof addr === "string") throw Error();
    vi.stubEnv("https_proxy", `http://127.0.0.1:${addr.port}`);
    vi.stubEnv("no_proxy", "unrelated.invalid");
    vi.stubEnv("E2B_SANDBOX_URL", undefined);
    const config = {
      apiUrl: `https://127.0.0.1:${addr.port}`,
      apiKey: "dummy",
      domain: "sandbox.test",
      template: "test",
      idleSeconds: 300,
      maxConcurrent: 1,
      allowInternet: false,
    };
    expect(await checkE2B(config)).toBe("unavailable");
    expect(tunnels).toBe(1);
    vi.stubEnv("no_proxy", "127.0.0.1");
    expect(await checkE2B(config)).toBe("unavailable");
    expect(tunnels).toBe(1);
  } finally {
    vi.unstubAllEnvs();
    proxy.close();
  }
});
