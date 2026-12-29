import { deploymentModelOptions, ProviderCatalogCache } from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import * as db from "@rakazo/db";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DeploymentModelSettingsDeps } from "./deployment-model-settings.js";
import {
  getDeploymentModelSettings,
  listDeploymentModels,
  updateDeploymentModelSettings,
} from "./deployment-model-settings.js";

const admin: Actor = {
  userId: "admin-user",
  spaceId: "admin-space",
  email: "admin@rakazo.test",
  isDeploymentOwner: false,
};
const member: Actor = { ...admin, userId: "member-user", email: "member@rakazo.test" };

type Row = {
  deploymentModelProvider: string | null;
  deploymentModelId: string | null;
  deploymentModelCredentialCipher: string | null;
};

function setup(
  options: { row?: Row | null; credits?: boolean; catalog?: ProviderCatalogCache } = {},
) {
  let row: Row | null = options.row ?? null;
  let sealed = 0;
  const deploymentSettings = {
    findUnique: vi.fn(async () => (row ? { ...row } : null)),
    upsert: vi.fn(async ({ update }: { update: Row }) => {
      row = { ...update };
      return row;
    }),
    update: vi.fn(async ({ data }: { data: Row }) => {
      row = { ...row!, ...data };
      return row;
    }),
  };
  const prisma = {
    deploymentSettings,
    user: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => ({
        email: where.id === admin.userId ? admin.email : member.email,
        emailVerified: true,
      })),
    },
    $transaction: vi.fn(async (work: (tx: unknown) => unknown) => work(prisma)),
  };
  const secrets = {
    put: vi.fn(async (_plaintext: string, _context: unknown, _options: unknown) => ({
      id: "record",
      ciphertext: `sealed-${++sealed}`,
    })),
    load: vi.fn(async (_ref: string, _context: unknown) =>
      JSON.stringify({ kind: "api_key", key: "fake-saved-key" }),
    ),
    delete: vi.fn(async () => undefined),
    isRemote: () => false,
  };
  const modelConnectionCheck = vi.fn(async () => undefined);
  const deps = {
    prisma,
    secrets,
    jobs: {},
    billing: options.credits ? { modelCreditsEnabled: true } : undefined,
    modelConnectionCheck,
    providerCatalog: options.catalog ?? new ProviderCatalogCache({ enabled: false }),
    env: { adminEmails: [admin.email] },
  } as unknown as DeploymentModelSettingsDeps;
  return { deps, secrets, modelConnectionCheck, row: () => row };
}

const choice = { provider: "anthropic", modelId: "claude-sonnet-5" };

afterEach(() => vi.unstubAllEnvs());

describe("the model an admin sets for everyone", () => {
  it("is for admins only", async () => {
    const { deps, secrets } = setup();
    await expect(getDeploymentModelSettings(deps, member)).rejects.toThrow("Admins only");
    await expect(
      updateDeploymentModelSettings(deps, member, { ...choice, apiKey: "fake-admin-key" }),
    ).rejects.toThrow("Admins only");
    expect(secrets.put).not.toHaveBeenCalled();
  });

  it("checks and seals the key, and never returns it", async () => {
    const { deps, secrets, modelConnectionCheck, row } = setup();
    const settings = await updateDeploymentModelSettings(deps, admin, {
      ...choice,
      apiKey: "fake-admin-key",
    });
    expect(modelConnectionCheck).toHaveBeenCalledWith(
      { provider: "anthropic", id: "claude-sonnet-5", apiKey: "fake-admin-key" },
      expect.anything(),
    );
    expect(secrets.put).toHaveBeenCalledWith(
      JSON.stringify({ kind: "api_key", key: "fake-admin-key" }),
      expect.anything(),
      { recordId: "deployment-model" },
    );
    expect(row()).toEqual({
      deploymentModelProvider: "anthropic",
      deploymentModelId: "claude-sonnet-5",
      deploymentModelCredentialCipher: "sealed-1",
    });
    expect(settings).toMatchObject({ ...choice, keySaved: true });
    expect(JSON.stringify(settings)).not.toContain("fake-admin-key");
    expect(JSON.stringify(await getDeploymentModelSettings(deps, admin))).not.toContain("sealed");
  });

  it("keeps the saved key for another model of the same provider only", async () => {
    const { deps, secrets, row, modelConnectionCheck } = setup({
      row: {
        deploymentModelProvider: "anthropic",
        deploymentModelId: "claude-sonnet-5",
        deploymentModelCredentialCipher: "sealed-earlier",
      },
    });
    await updateDeploymentModelSettings(deps, admin, {
      provider: "anthropic",
      modelId: "claude-haiku-5-5",
    });
    expect(secrets.put).not.toHaveBeenCalled();
    // The kept key is checked against the newly chosen model.
    expect(secrets.load).toHaveBeenCalledWith("sealed-earlier", "deployment-model");
    expect(modelConnectionCheck).toHaveBeenCalledWith(
      { provider: "anthropic", id: "claude-haiku-5-5", apiKey: "fake-saved-key" },
      expect.anything(),
    );
    expect(row()).toMatchObject({
      deploymentModelId: "claude-haiku-5-5",
      deploymentModelCredentialCipher: "sealed-earlier",
    });
    await expect(
      updateDeploymentModelSettings(deps, admin, {
        provider: "deepseek",
        modelId: "deepseek-flash",
      }),
    ).rejects.toThrow("Enter an API key");
  });

  it("refuses a rejected key without echoing it", async () => {
    const { deps, modelConnectionCheck, secrets } = setup();
    modelConnectionCheck.mockRejectedValueOnce(new Error("bad key fake-admin-key"));
    const failure = updateDeploymentModelSettings(deps, admin, {
      ...choice,
      apiKey: "fake-admin-key",
    });
    await expect(failure).rejects.toThrow();
    await expect(failure).rejects.not.toThrow("fake-admin-key");
    expect(secrets.put).not.toHaveBeenCalled();
  });

  it("reports a cancelled save as cancelled, not as a rejected key", async () => {
    const { deps, modelConnectionCheck } = setup();
    const cancelled = new AbortController();
    const reason = new Error("Request cancelled");
    modelConnectionCheck.mockImplementationOnce(async () => {
      cancelled.abort(reason);
      throw reason;
    });
    await expect(
      updateDeploymentModelSettings(
        deps,
        admin,
        { ...choice, apiKey: "fake-admin-key" },
        cancelled.signal,
      ),
    ).rejects.toBe(reason);
  });

  it("keeps a key only on the same server and supports keyless endpoints", async () => {
    const { deps, secrets } = setup();
    secrets.load.mockImplementation(async () => secrets.put.mock.calls.at(-1)![0]);
    const endpoint = {
      provider: "openai-compatible",
      baseUrl: "https://gateway.example.com/v1",
      modelId: "custom",
    };
    const settings = await updateDeploymentModelSettings(deps, admin, {
      ...endpoint,
      apiKey: "fake-gateway-key",
    });
    expect(settings).toMatchObject({ ...endpoint, keySaved: true });
    expect(JSON.stringify(settings)).not.toContain("fake-gateway-key");
    await updateDeploymentModelSettings(deps, admin, { ...endpoint, modelId: "other" });
    expect(secrets.put).toHaveBeenCalledTimes(1);
    const changed = await updateDeploymentModelSettings(deps, admin, {
      ...endpoint,
      baseUrl: "https://other.example.com/v1",
    });
    expect(changed.keySaved).toBe(false);
    expect(secrets.put.mock.calls.at(-1)![0]).not.toContain("fake-gateway-key");
    await expect(
      updateDeploymentModelSettings(deps, admin, { ...endpoint, baseUrl: "http://127.0.0.1/v1" }),
    ).rejects.toThrow();
    expect(secrets.put).toHaveBeenCalledTimes(2);
  });

  it("refuses a model the provider does not list and a provider the allowlist leaves out", async () => {
    const { deps } = setup();
    await expect(
      updateDeploymentModelSettings(deps, admin, {
        provider: "anthropic",
        modelId: "not-a-model",
        apiKey: "fake-admin-key",
      }),
    ).rejects.toThrow("Unknown model for this provider");
    await expect(
      updateDeploymentModelSettings(deps, admin, {
        provider: "openai-compatible",
        modelId: "custom",
        apiKey: "fake-admin-key",
      }),
    ).rejects.toThrow("Base URL is required");
    vi.stubEnv("RAKAZO_MODEL_PROVIDER_ALLOWLIST", "openrouter");
    await expect(
      updateDeploymentModelSettings(deps, admin, { ...choice, apiKey: "fake-admin-key" }),
    ).rejects.toThrow("This model provider is not allowed on this server.");
    expect(
      (await getDeploymentModelSettings(deps, admin)).providers.map((provider) => provider.id),
    ).toEqual(["openrouter"]);
  });

  describe("models newer than the bundled list", () => {
    const provider = "opencode-go";
    const modelId = "example-new-chat";
    const savedRow = {
      deploymentModelProvider: provider,
      deploymentModelId: modelId,
      deploymentModelCredentialCipher: "sealed-earlier",
    };
    const bundled = () => deploymentModelOptions(provider).map((model) => model.id);
    const live = (enabled = true) => {
      const probe = vi.fn(async (_input: { provider: string; apiKey: string }) => [
        ...bundled(),
        modelId,
      ]);
      return { probe, catalog: new ProviderCatalogCache({ enabled, probe }) };
    };
    const ids = (list: { models: { id: string }[] }) => list.models.map((model) => model.id);

    it("lists them for the typed key and, once per key, for the saved one", async () => {
      const { probe, catalog } = live();
      const { deps } = setup({ catalog, row: { ...savedRow, deploymentModelId: bundled()[0]! } });
      const typed = await listDeploymentModels(deps, admin, { provider, apiKey: "fake-typed-key" });
      expect(ids(typed)).toContain(modelId);
      expect(probe.mock.calls.at(-1)![0]).toEqual({ provider, apiKey: "fake-typed-key" });
      for (let read = 0; read < 2; read++)
        expect(ids(await listDeploymentModels(deps, admin, { provider }))).toContain(modelId);
      expect(probe).toHaveBeenCalledTimes(2);
      expect(probe.mock.calls.at(-1)![0]).toEqual({ provider, apiKey: "fake-saved-key" });
    });

    it("falls back to the bundled list without a key, an answer or live probing", async () => {
      const { probe, catalog } = live();
      const { deps } = setup({ catalog });
      expect(ids(await listDeploymentModels(deps, admin, { provider }))).toEqual(bundled());
      expect(probe).not.toHaveBeenCalled();
      probe.mockRejectedValueOnce(new Error("offline"));
      const failed = await listDeploymentModels(deps, admin, { provider, apiKey: "fake-key" });
      expect(ids(failed)).toEqual(bundled());
      const off = live(false);
      const list = await listDeploymentModels(setup({ catalog: off.catalog }).deps, admin, {
        provider,
        apiKey: "fake-key",
      });
      expect(ids(list)).toEqual(bundled());
      expect(off.probe).not.toHaveBeenCalled();
    });

    it("sends no key for a member or a provider the allowlist leaves out", async () => {
      const { probe, catalog } = live();
      const { deps } = setup({ catalog });
      const input = { provider, apiKey: "fake-key" };
      await expect(listDeploymentModels(deps, member, input)).rejects.toThrow("Admins only");
      vi.stubEnv("RAKAZO_MODEL_PROVIDER_ALLOWLIST", "openrouter");
      await expect(listDeploymentModels(deps, admin, input)).rejects.toThrow("not allowed");
      expect(probe).not.toHaveBeenCalled();
    });

    it("saves one the provider lists and shows it without asking again", async () => {
      const { probe, catalog } = live();
      const { deps, row } = setup({ catalog });
      const input = { provider, modelId, apiKey: "fake-admin-key" };
      const settings = await updateDeploymentModelSettings(deps, admin, input);
      expect(row()?.deploymentModelId).toBe(modelId);
      expect(settings).toMatchObject({ provider, modelId, keySaved: true });
      expect(settings.providers.find((entry) => entry.id === provider)?.models).toContainEqual(
        expect.objectContaining({ id: modelId }),
      );
      expect(probe).toHaveBeenCalledTimes(1);
      // Replacing the key keeps the saved model even while the list cannot be read.
      probe.mockRejectedValue(new Error("offline"));
      await updateDeploymentModelSettings(deps, admin, { ...input, apiKey: "fake-other-key" });
      expect(row()?.deploymentModelCredentialCipher).toBe("sealed-2");
    });

    it("refuses one the provider does not list or cannot confirm", async () => {
      const { probe, catalog } = live();
      const { deps, secrets } = setup({ catalog });
      const save = (id: string) =>
        updateDeploymentModelSettings(deps, admin, { provider, modelId: id, apiKey: "fake-key" });
      await expect(save("example-other-chat")).rejects.toThrow("Unknown model for this provider");
      probe.mockRejectedValueOnce(new Error("offline"));
      await expect(save(modelId)).rejects.toThrow("Could not confirm this model");
      expect(secrets.put).not.toHaveBeenCalled();
    });
  });

  it("offers nothing on a credits deployment, whose model is the operator's", async () => {
    const { deps } = setup({ credits: true });
    expect((await getDeploymentModelSettings(deps, admin)).providers).toEqual([]);
    await expect(
      updateDeploymentModelSettings(deps, admin, { ...choice, apiKey: "fake-admin-key" }),
    ).rejects.toThrow("This server's model is set by its operator");
  });

  it("shows an inactive saved model as the environment's and keeps its key removable", async () => {
    const row = {
      deploymentModelProvider: "anthropic",
      deploymentModelId: "claude-sonnet-5",
      deploymentModelCredentialCipher: "sealed-earlier",
    };
    expect(await getDeploymentModelSettings(setup({ row }).deps, admin)).toMatchObject({
      provider: "anthropic",
      keySaved: true,
    });
    expect(
      await getDeploymentModelSettings(setup({ row, credits: true }).deps, admin),
    ).toMatchObject({ provider: null, modelId: null, keySaved: true });
    const retired = { ...row, deploymentModelId: "example-retired-model" };
    expect(await getDeploymentModelSettings(setup({ row: retired }).deps, admin)).toMatchObject({
      provider: null,
      modelId: null,
      keySaved: true,
    });
    vi.stubEnv("RAKAZO_MODEL_PROVIDER_ALLOWLIST", "openrouter");
    expect(await getDeploymentModelSettings(setup({ row }).deps, admin)).toMatchObject({
      provider: null,
      modelId: null,
      keySaved: true,
    });
  });

  it("audits committed changes without including the key", async () => {
    const record = vi.spyOn(db, "recordSecurityEvent").mockResolvedValue(undefined);
    try {
      const { deps } = setup();
      await updateDeploymentModelSettings(deps, admin, { provider: null });
      expect(record).not.toHaveBeenCalled();
      await updateDeploymentModelSettings(deps, admin, { ...choice, apiKey: "fake-admin-key" });
      await updateDeploymentModelSettings(deps, admin, choice);
      await updateDeploymentModelSettings(deps, admin, { ...choice, modelId: "claude-haiku-5-5" });
      await updateDeploymentModelSettings(deps, admin, { provider: null });
      await updateDeploymentModelSettings(deps, admin, { provider: null });
      expect(record.mock.calls.map(([event]) => event)).toEqual(
        ["created", "changed", "deleted"].map((verb) => ({
          type: `credential.${verb}`,
          userId: admin.userId,
          spaceId: admin.spaceId,
          metadata: {
            procedure: "models.deployment.update",
            kind: "deployment_model",
            provider: choice.provider,
          },
        })),
      );
    } finally {
      record.mockRestore();
    }
  });

  it("goes back to the environment's model and removes the key", async () => {
    const { deps, secrets, row } = setup({
      row: {
        deploymentModelProvider: "anthropic",
        deploymentModelId: "claude-sonnet-5",
        deploymentModelCredentialCipher: "sealed-earlier",
      },
    });
    const settings = await updateDeploymentModelSettings(deps, admin, { provider: null });
    expect(row()).toEqual({
      deploymentModelProvider: null,
      deploymentModelId: null,
      deploymentModelCredentialCipher: null,
    });
    expect(secrets.delete).toHaveBeenCalledWith("sealed-earlier", "deployment-model");
    expect(settings).toMatchObject({ provider: null, modelId: null, keySaved: false });
  });
});
