import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";

// Runs only when an S3-compatible test endpoint is given (e.g. moto_server or MinIO):
//   S3_TEST_ENDPOINT=http://127.0.0.1:4905 npm test
const endpoint = process.env.S3_TEST_ENDPOINT;

describe("S3-compatible storage for KYC files", { skip: !endpoint && "S3_TEST_ENDPOINT not set" }, () => {
  let helpers: typeof import("./helpers");
  let s3: import("@aws-sdk/client-s3").S3Client;
  let sdk: typeof import("@aws-sdk/client-s3");
  const bucket = `kyc-test-${Date.now()}`;

  before(async () => {
    Object.assign(process.env, {
      STORAGE_DRIVER: "s3",
      S3_BUCKET: bucket,
      S3_REGION: "us-east-1",
      S3_ENDPOINT: endpoint,
      S3_FORCE_PATH_STYLE: "true",
      S3_ACCESS_KEY_ID: "test",
      S3_SECRET_ACCESS_KEY: "test",
    });
    sdk = await import("@aws-sdk/client-s3");
    s3 = new sdk.S3Client({ region: "us-east-1", endpoint, forcePathStyle: true, credentials: { accessKeyId: "test", secretAccessKey: "test" } });
    await s3.send(new sdk.CreateBucketCommand({ Bucket: bucket }));
    helpers = await import("./helpers");
    await helpers.startServers();
    await helpers.resetDb();
  });
  after(async () => helpers?.stopServers());

  it("an uploaded KYC document lands in the bucket encrypted and comes back intact", async () => {
    const s = await helpers.seed();
    const rt = await helpers.login(s.retailer.phone);
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("secret pan card image bytes")]);
    const fd = new FormData();
    fd.append("type", "PAN_CARD");
    fd.append("file", new Blob([jpeg]), "pan.jpg");
    const up = await fetch(`${helpers.API}/kyc/documents`, { method: "POST", headers: { Authorization: `Bearer ${rt}` }, body: fd });
    assert.equal(up.status, 201);
    const doc = (await up.json()).document;

    const { prisma } = await import("../src/config/prisma");
    const row = await prisma.kycDocument.findUniqueOrThrow({ where: { id: doc.id } });
    const obj = await s3.send(new sdk.GetObjectCommand({ Bucket: bucket, Key: row.storageKey }));
    const stored = Buffer.from(await obj.Body!.transformToByteArray());
    assert.ok(!stored.includes(Buffer.from("secret pan card")), "object must be encrypted at rest");

    const back = await fetch(`${helpers.API}/kyc/documents/${doc.id}/file`, { headers: { Authorization: `Bearer ${rt}` } });
    assert.ok(Buffer.from(await back.arrayBuffer()).equals(jpeg));

    const del = await fetch(`${helpers.API}/kyc/documents/${doc.id}`, { method: "DELETE", headers: { Authorization: `Bearer ${rt}` } });
    assert.equal(del.status, 200);
    await assert.rejects(s3.send(new sdk.GetObjectCommand({ Bucket: bucket, Key: row.storageKey })));
  });
});
