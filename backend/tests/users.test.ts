import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/config/prisma";
import { api, login, resetDb, seed, startServers, stopServers } from "./helpers";

let s: Awaited<ReturnType<typeof seed>>;
before(startServers);
after(stopServers);
beforeEach(async () => {
  await resetDb();
  s = await seed();
});

const phones = (r: { body: { users: { phone: string }[] } }) => r.body.users.map((u) => u.phone).sort();

describe("users list", () => {
  it("admin sees every user with scope=downline, only direct children by default", async () => {
    const ad = await login(s.admin.phone);
    const all = await api("GET", "/users?scope=downline", undefined, ad);
    assert.deepEqual(phones(all), [s.md.phone, s.dist.phone, s.retailer.phone, s.retailer2.phone].sort());
    const retailer = all.body.users.find((u: { phone: string }) => u.phone === s.retailer.phone);
    assert.equal(retailer.parent.phone, s.dist.phone);
    assert.equal(retailer.isDirect, false);
    assert.deepEqual(phones(await api("GET", "/users", undefined, ad)), [s.md.phone]);
  });

  it("a manager sees their whole downline but nothing above or beside it", async () => {
    const md = await login(s.md.phone);
    assert.deepEqual(phones(await api("GET", "/users?scope=downline", undefined, md)), [s.dist.phone, s.retailer.phone, s.retailer2.phone].sort());
    const dist = await login(s.dist.phone);
    const r = await api("GET", `/users?scope=downline&search=${s.md.phone}`, undefined, dist);
    assert.equal(r.body.users.length, 0);
  });

  it("filters (role, parent, search) and paging", async () => {
    const ad = await login(s.admin.phone);
    assert.deepEqual(phones(await api("GET", "/users?scope=downline&role=RETAILER", undefined, ad)), [s.retailer.phone, s.retailer2.phone].sort());
    assert.deepEqual(phones(await api("GET", `/users?scope=downline&parentId=${s.dist.id}`, undefined, ad)), [s.retailer.phone, s.retailer2.phone].sort());
    const p = await api("GET", "/users?scope=downline&page=1&pageSize=2", undefined, ad);
    assert.equal(p.body.users.length, 2);
    assert.equal(p.body.total, 4);
    assert.equal((await api("GET", "/users?scope=downline&search=Two", undefined, ad)).body.users[0].phone, s.retailer2.phone);
  });

  it("commission pack: direct parent or admin only; status: anyone above in the chain", async () => {
    const pack = await prisma.commissionPack.findFirstOrThrow();
    const md = await login(s.md.phone);
    assert.equal((await api("PATCH", `/users/${s.retailer.id}/commission`, { commissionPackId: pack.id }, md)).status, 403);
    const ad = await login(s.admin.phone);
    assert.equal((await api("PATCH", `/users/${s.retailer.id}/commission`, { commissionPackId: pack.id }, ad)).status, 200);
    assert.equal((await api("PATCH", `/users/${s.retailer.id}/status`, { status: "SUSPENDED" }, md)).status, 200);
    const dist2 = await login(s.retailer2.phone);
    assert.equal((await api("GET", "/users?scope=downline", undefined, dist2)).body.users.length, 0);
  });
});
