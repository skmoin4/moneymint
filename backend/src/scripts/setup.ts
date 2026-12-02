/**
 * First-time setup of a live (or test) server — safe to run again.
 *
 *   node dist/scripts/setup.js --admin-phone 98XXXXXXXX --admin-name "Owner Name"
 *
 * Creates the operator list, telecom circles, payment modes and an empty "Standard Pack"
 * (no test vendors, no sample plans), and the first admin account if none exists — its
 * password is generated and printed once. Change it after the first login and turn on
 * two-factor login.
 */
import "dotenv/config";
import crypto from "crypto";
import bcrypt from "bcrypt";
import { prisma } from "../config/prisma";
import { generateReferralCode } from "../utils/referral";

const OPERATORS: [string, string, string][] = [
  ["Airtel", "AIRTEL", "PREPAID"], ["Jio", "JIO", "PREPAID"], ["Vodafone Idea", "VI", "PREPAID"], ["BSNL", "BSNL", "PREPAID"],
  ["Airtel Postpaid", "AIRTELPOST", "POSTPAID"], ["Jio Postpaid", "JIOPOST", "POSTPAID"], ["Vi Postpaid", "VIPOST", "POSTPAID"],
  ["Tata Play", "TATAPLAY", "DTH"], ["Dish TV", "DISHTV", "DTH"], ["Airtel Digital TV", "AIRTELDTH", "DTH"], ["Sun Direct", "SUNDIRECT", "DTH"], ["d2h", "D2H", "DTH"],
  ["MSEB Electricity", "MSEB", "ELECTRICITY"], ["Tata Power", "TATAPOWER", "ELECTRICITY"], ["Bharat Gas", "BHARATGAS", "GAS"],
  ["ICICI FASTag", "ICICIFASTAG", "FASTAG"], ["Paytm FASTag", "PAYTMFASTAG", "FASTAG"],
  ["Money Transfer", "DMT", "DMT"], ["Aadhaar Banking", "AEPS", "AEPS"],
];

const CIRCLES: [string, string, string][] = [
  ["Andhra Pradesh", "AP", "Andhra Pradesh"], ["Assam", "AS", "Assam"], ["Bihar & Jharkhand", "BR", "Bihar"], ["Chennai", "CH", "Tamil Nadu"],
  ["Delhi NCR", "DEL", "Delhi"], ["Gujarat", "GUJ", "Gujarat"], ["Haryana", "HR", "Haryana"], ["Himachal Pradesh", "HP", "Himachal Pradesh"],
  ["Jammu & Kashmir", "JK", "Jammu & Kashmir"], ["Karnataka", "KTK", "Karnataka"], ["Kerala", "KL", "Kerala"], ["Kolkata", "KOL", "West Bengal"],
  ["Madhya Pradesh & Chhattisgarh", "MP", "Madhya Pradesh"], ["Maharashtra & Goa", "MAH", "Maharashtra"], ["Mumbai", "MUM", "Maharashtra"],
  ["North East", "NE", "North East"], ["Odisha", "OR", "Odisha"], ["Punjab", "PB", "Punjab"], ["Rajasthan", "RJ", "Rajasthan"],
  ["Tamil Nadu", "TN", "Tamil Nadu"], ["Uttar Pradesh (East)", "UPE", "Uttar Pradesh"], ["Uttar Pradesh (West)", "UPW", "Uttar Pradesh"], ["West Bengal", "WB", "West Bengal"],
];

function arg(name: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  for (const [name, code, type] of OPERATORS) await prisma.operator.upsert({ where: { code }, update: {}, create: { name, code, type } });
  for (const [name, code, state] of CIRCLES) await prisma.circle.upsert({ where: { code }, update: {}, create: { name, code, state } });
  for (const name of ["CASH", "UPI", "NEFT", "IMPS", "BANK_TRANSFER"]) await prisma.paymentMode.upsert({ where: { name }, update: {}, create: { name } });
  await prisma.commissionPack.upsert({ where: { name: "Standard Pack" }, update: {}, create: { name: "Standard Pack" } });
  console.log(`Base data ready: ${OPERATORS.length} operators, ${CIRCLES.length} circles, payment modes, Standard Pack.`);

  if (await prisma.user.findFirst({ where: { role: "ADMIN" } })) {
    console.log("An admin account already exists — not creating another.");
    return;
  }
  const phone = arg("admin-phone");
  const name = arg("admin-name") ?? "Administrator";
  if (!phone || !/^\d{10}$/.test(phone)) {
    console.log("No admin yet. Run again with --admin-phone <10-digit mobile> --admin-name \"Your Name\" to create it.");
    return;
  }
  const password = crypto.randomBytes(9).toString("base64url");
  await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: { name, phone, role: "ADMIN", passwordHash: await bcrypt.hash(password, 10), referralCode: await generateReferralCode() },
    });
    await tx.wallet.create({ data: { userId: user.id, balance: 0 } });
  });
  console.log(`\nAdmin created: ${phone}\nTemporary password (shown once): ${password}\nLog in, change it, and turn on two-factor login (Login Security).\n`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
