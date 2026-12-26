import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { isDeepStrictEqual } from "node:util";
import { PrismaService } from "../common/prisma/prisma.service";
import type { AdminState, ContentCharacter } from "./content.types";

export type ContentReadScope = "all" | "published" | "download" | "developer" | "holiday";

@Injectable()
export class ContentRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Import the legacy files exactly once, including an intentionally empty catalog. */
  async initialize(load: () => AdminState): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      await tx.siteSettings.upsert({
        where: { id: 1 }, update: {},
        create: { id: 1, instructions: "", developerName: "", developerEmail: "", wechatQr: "", qqQr: "" },
      });
      await tx.$queryRaw`SELECT id FROM SiteSettings WHERE id = 1 FOR UPDATE`;
      const settings = await tx.siteSettings.findUniqueOrThrow({ where: { id: 1 } });
      if (settings.initialized) return false;
      await this.save(tx, null, load());
      return true;
    }, { timeout: 60_000 });
  }

  /** Read a consistent snapshot without retaining a process-local copy. */
  read<T>(work: (state: AdminState) => T | Promise<T>, scope: ContentReadScope = "all"): Promise<T> {
    return this.prisma.$transaction(async (tx) => work(await this.load(tx, scope)), {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
    });
  }

  /** Check only matching artwork and its character policy without loading unrelated management data. */
  async hasResource(path: string, stage: "draft" | "published", characterIds: string[] = []): Promise<boolean> {
    return !!await this.prisma.contentAction.findFirst({
      where: { stage, OR: [{ url: path }, { preview: path }],
        ...(stage === "published" ? { character: { OR: [{ restricted: false }, { id: { in: characterIds } }] } } : {}),
      },
      select: { id: true },
    });
  }

  /** Serialize management edits and commit only changed rows in one transaction. */
  mutate<T>(work: (state: AdminState) => T | Promise<T>): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM SiteSettings WHERE id = 1 FOR UPDATE`;
      const before = await this.load(tx);
      const state = structuredClone(before);
      const result = await work(state);
      await this.save(tx, before, state);
      return result;
    }, { timeout: 60_000, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  /** Map relational rows back to the existing API contract, preserving display order. */
  private async load(tx: Prisma.TransactionClient, scope: ContentReadScope = "all"): Promise<AdminState> {
    const settings = await tx.siteSettings.findUniqueOrThrow({ where: { id: 1 } });
    if (!settings.initialized) throw new Error("Content database has not been initialized");
    const characters = scope === "all" || scope === "published" ? await tx.contentCharacter.findMany({
      ...(scope === "published" ? { where: { stage: "published" } } : {}),
      orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
      include: { actions: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }] } },
    }) : [];
    const convert = (stage: string): ContentCharacter[] => characters.filter((item) => item.stage === stage).map((item) => ({
      id: item.id, name: item.name, gender: item.gender as ContentCharacter["gender"], enabled: item.enabled,
      restricted: item.restricted,
      accessMode: item.accessMode as ContentCharacter["accessMode"],
      shareQuotes: (item.shareQuotes ?? []) as string[],
      ...(item.defaultActionId ? { defaultActionId: item.defaultActionId } : {}),
      actions: item.actions.map(({ stage: _stage, characterId: _characterId, sortOrder: _order, ...action }) => action),
    }));
    const releases = scope === "all" ? await tx.desktopRelease.findMany({ orderBy: [{ sortOrder: "asc" }, { id: "asc" }] }) : [];
    const update = scope === "all" || scope === "download" ? await tx.desktopUpdate.findUnique({ where: { id: 1 }, include: { artifacts: true } }) : null;
    const latest: AdminState["latest"] = update ? {
      version: update.version, ...(update.title === null ? {} : { title: update.title }),
      notes: update.notes, pub_date: update.publishedAt.toISOString(), platforms: {}, installers: {},
    } : null;
    if (latest && update) for (const item of update.artifacts) {
      if (item.kind === "update") latest.platforms[item.platform] = {
        url: item.url, signature: item.signature ?? "",
        ...(item.version === null ? {} : { version: item.version }),
        ...(item.title === null ? {} : { title: item.title }),
        ...(item.notes === null ? {} : { notes: item.notes }),
        ...(item.instructions === null ? {} : { instructions: item.instructions }),
        ...(item.publishedAt === null ? {} : { pub_date: item.publishedAt.toISOString() }),
      };
      else if (item.kind === "installer") latest.installers![item.platform] = { url: item.url };
    }
    return {
      characters: convert("draft"),
      shareQuotes: (settings.shareQuotes ?? []) as string[],
      catalog: { revision: settings.contentRevision, shareQuotes: (settings.publishedShareQuotes ?? []) as string[], characters: convert("published") },
      releases: releases.map(({ sortOrder: _order, installerUrl, publishedAt, createdAt, ...item }) => ({
        ...item, createdAt: createdAt.toISOString(),
        ...(installerUrl ? { installerUrl } : {}), ...(publishedAt ? { publishedAt: publishedAt.toISOString() } : {}),
      })),
      instructions: settings.instructions,
      developer: { name: settings.developerName, email: settings.developerEmail, wechatQr: settings.wechatQr, qqQr: settings.qqQr },
      ...(settings.holidayGreeting ? { holidayGreeting: settings.holidayGreeting as unknown as AdminState["holidayGreeting"] } : {}),
      latest,
    };
  }

  /** Persist individual business fields rather than storing the old state as a JSON blob. */
  private async save(tx: Prisma.TransactionClient, before: AdminState | null, state: AdminState): Promise<void> {
    if (!before || before.instructions !== state.instructions || before.catalog.revision !== state.catalog.revision || !isDeepStrictEqual(before.developer, state.developer) || !isDeepStrictEqual(before.shareQuotes, state.shareQuotes) || !isDeepStrictEqual(before.holidayGreeting, state.holidayGreeting)) {
      await tx.siteSettings.update({ where: { id: 1 }, data: {
        initialized: true, contentRevision: state.catalog.revision, instructions: state.instructions,
        shareQuotes: state.shareQuotes ?? [], publishedShareQuotes: state.catalog.shareQuotes ?? [],
        developerName: state.developer.name, developerEmail: state.developer.email,
        wechatQr: state.developer.wechatQr, qqQr: state.developer.qqQr,
        ...(state.holidayGreeting ? { holidayGreeting: state.holidayGreeting as unknown as Prisma.InputJsonValue } : {}),
      } });
    }
    for (const stage of ["draft", "published"]) {
      const previous = (stage === "draft" ? before?.characters : before?.catalog.characters) ?? [];
      const characters = stage === "draft" ? state.characters : state.catalog.characters;
      for (const removed of previous.filter((item) => !characters.some((next) => next.id === item.id))) {
        await tx.contentCharacter.delete({ where: { stage_id: { stage, id: removed.id } } });
      }
      for (const [sortOrder, character] of characters.entries()) {
        const oldIndex = previous.findIndex((item) => item.id === character.id);
        const old = previous[oldIndex];
        const { actions, defaultActionId, ...fields } = character;
        const data = { ...fields, shareQuotes: fields.shareQuotes ?? [], restricted: fields.restricted ?? false, accessMode: fields.accessMode ?? (fields.restricted ? "invite" : "public"), defaultActionId: defaultActionId ?? null, sortOrder };
        if (!old || oldIndex !== sortOrder || !isDeepStrictEqual({ ...old, actions: [] }, { ...character, actions: [] })) {
          await tx.contentCharacter.upsert({ where: { stage_id: { stage, id: character.id } }, create: { stage, ...data }, update: data });
        }
        const previousActions = old?.actions ?? [];
        for (const removed of previousActions.filter((item) => !actions.some((next) => next.id === item.id))) {
          await tx.contentAction.delete({ where: { stage_characterId_id: { stage, characterId: character.id, id: removed.id } } });
        }
        for (const [order, action] of actions.entries()) {
          const index = previousActions.findIndex((item) => item.id === action.id);
          if (index === order && isDeepStrictEqual(previousActions[index], action)) continue;
          const data = { ...action, sortOrder: order };
          await tx.contentAction.upsert({
            where: { stage_characterId_id: { stage, characterId: character.id, id: action.id } },
            create: { stage, characterId: character.id, ...data }, update: data,
          });
        }
      }
    }
    const characterIds = [...new Set([...state.characters, ...state.catalog.characters].map((item) => item.id))];
    await tx.characterGrant.deleteMany({ where: { characterId: { notIn: characterIds } } });
    await tx.characterApplication.deleteMany({ where: { characterId: { notIn: characterIds } } });
    await tx.characterInvite.deleteMany({ where: { characterId: { notIn: characterIds } } });
    for (const removed of before?.releases ?? []) if (!state.releases.some((item) => item.id === removed.id)) {
      await tx.desktopRelease.delete({ where: { id: removed.id } });
    }
    for (const [sortOrder, release] of state.releases.entries()) {
      const oldIndex = before?.releases.findIndex((item) => item.id === release.id) ?? -1;
      if (oldIndex === sortOrder && isDeepStrictEqual(before?.releases[oldIndex], release)) continue;
      const data = { ...release, instructions: release.instructions ?? "", sortOrder, installerUrl: release.installerUrl ?? null, createdAt: new Date(release.createdAt), publishedAt: release.publishedAt ? new Date(release.publishedAt) : null };
      await tx.desktopRelease.upsert({ where: { id: release.id }, create: data, update: data });
    }
    if (!isDeepStrictEqual(before?.latest ?? null, state.latest)) {
      const latest = state.latest;
      if (!latest) await tx.desktopUpdate.deleteMany({ where: { id: 1 } });
      else {
        const data = { version: latest.version, title: latest.title ?? null, notes: latest.notes, publishedAt: new Date(latest.pub_date) };
        await tx.desktopUpdate.upsert({ where: { id: 1 }, create: { id: 1, ...data }, update: data });
        await tx.desktopUpdateArtifact.deleteMany({ where: { updateId: 1 } });
        const artifacts = [
          ...Object.entries(latest.platforms).map(([platform, { pub_date, ...artifact }]) => ({ updateId: 1, kind: "update", platform, ...artifact, publishedAt: pub_date ? new Date(pub_date) : null })),
          ...Object.entries(latest.installers ?? {}).map(([platform, artifact]) => ({ updateId: 1, kind: "installer", platform, url: artifact.url, signature: null })),
        ];
        if (artifacts.length) await tx.desktopUpdateArtifact.createMany({ data: artifacts });
      }
    }
  }
}
