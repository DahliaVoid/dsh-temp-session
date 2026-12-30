import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { cleanup } from "../lib/index.js";

async function fixture(t) {
	const root = await mkdtemp(join(await realpath(tmpdir()), "dsh-temp-session-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
	async function stale(id = "session-" + randomUUID()) {
		const dir = join(root, id);
		await mkdir(dir);
		await utimes(dir, old, old);
		return id;
	}
	const persistence = { list: async () => [] };
	const ctx = {
		agents: { list: () => [] },
		workspaceRegistry: { list: () => [], archivedSessionIds: [] },
		get: name => name === "sessionPersistence" ? persistence : undefined,
	};
	return { root, old, stale, ctx, persistence };
}

test("启动时只回收过期空目录，不递归清理工作文件", async t => {
	const { root, old, stale, ctx } = await fixture(t);
	const project = join(root, await stale());
	await writeFile(join(project, "notes.txt"), "keep");
	await utimes(project, old, old);
	const unrelated = await stale("other-project");
	const fresh = "session-" + randomUUID();
	await mkdir(join(root, fresh));
	const empty = await stale();

	await cleanup(ctx, root);
	assert.equal(await readFile(join(project, "notes.txt"), "utf8"), "keep");
	const entries = await readdir(root);
	assert.ok(entries.includes(unrelated));
	assert.ok(entries.includes(fresh));
	assert.ok(!entries.includes(empty));
});

test("保留两种持久化记录、活跃会话和其他会话引用的工作目录", async t => {
	const { root, stale, ctx, persistence } = await fixture(t);
	const legacy = await stale();
	const snapshot = await stale();
	const shared = await stale();
	const live = await stale();
	const archived = await stale();
	const linked = await stale();
	persistence.list = async () => [
		{ id: legacy },
		{ header: { id: snapshot } },
		{ header: { id: "another-session", cwd: join(root, shared) } },
	];
	ctx.agents.list = () => [{ session: { id: live } }];
	ctx.workspaceRegistry.archivedSessionIds.push(archived);
	ctx.workspaceRegistry.list = () => [{ path: root, sessionIds: [linked] }];
	ctx.workspaceRegistry.delete = () => {};

	await cleanup(ctx, root);
	assert.deepEqual((await readdir(root)).sort(), [legacy, snapshot, shared, live, archived, linked].sort());
});

test("无法确认会话归属时跳过目录回收", async t => {
	const { root, stale, ctx, persistence } = await fixture(t);
	const empty = await stale();
	persistence.list = async () => [{ header: {} }];
	await cleanup(ctx, root);
	assert.deepEqual(await readdir(root), [empty]);
	ctx.get = () => undefined;
	await cleanup(ctx, root);
	assert.deepEqual(await readdir(root), [empty]);
});

test("等待持久化查询期间新增的共享目录引用也受保护", async t => {
	const { root, stale, ctx, persistence } = await fixture(t);
	const shared = await stale();
	persistence.hasStoredJsonl = async () => {
		ctx.agents.list = () => [{ session: { id: "another-session", header: { cwd: join(root, shared) } } }];
		return false;
	};

	await cleanup(ctx, root);
	assert.deepEqual(await readdir(root), [shared]);
});
