import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { executeCli } from "../src/cli/commands.ts";

const runsDir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-harness-demo-runs-"));
const outDir = path.resolve("output", "demo-mock");

async function step(title, argv) {
  console.log(`\n============================================================`);
  console.log(`▶ ${title}`);
  console.log(`$ script-harness ${argv.join(" ")}`);
  console.log(`============================================================`);
  const out = [];
  const err = [];
  const code = await executeCli(argv, {
    stdout: (t) => {
      out.push(t);
      console.log(t);
    },
    stderr: (t) => {
      err.push(t);
      console.error(t);
    },
  });
  if (code !== 0) {
    throw new Error(`Demo step failed (${title}): ${err.join("\n")}`);
  }
  return out.join("\n");
}

const startJson = await step("1. Khởi tạo phiên với brief 'Vì sao bầu trời có màu xanh?'", [
  "start",
  "--brief",
  "fixtures/brief.json",
  "--mode",
  "mock",
  "--runs-dir",
  runsDir,
  "--json",
]);
const runId = JSON.parse(startJson).runId;

await step("2. Xem dàn ý v1 đang chờ creator duyệt", ["show", runId, "--runs-dir", runsDir]);

await step("3. Creator duyệt dàn ý v1 -> sinh bản nháp v1 có số liệu thiếu nguồn ở tiêu đề và đoạn trùng kịch bản cũ", [
  "approve",
  runId,
  "outline",
  "--version",
  "1",
  "--runs-dir",
  runsDir,
]);

await step("4. Chiếu báo cáo kiểm chứng & vị trí từng cảnh báo", ["show", runId, "--runs-dir", runsDir]);

await step("5. Sửa bản nháp theo phản hồi creator (bỏ số liệu thiếu nguồn + viết lại đoạn trùng)", [
  "revise",
  runId,
  "draft",
  "--note",
  "Bỏ số liệu thiếu nguồn ở tiêu đề và viết lại đoạn trùng kịch bản cũ",
  "--runs-dir",
  runsDir,
]);

await step("6. Duyệt cuối draft v2 / report v2", [
  "approve",
  runId,
  "final",
  "--draft-version",
  "2",
  "--report-version",
  "2",
  "--decisions",
  "fixtures/decisions-empty.json",
  "--runs-dir",
  runsDir,
]);

await step("7. Xuất trọn bộ 4 tài liệu + hình ảnh minh họa cảnh", [
  "export",
  runId,
  "--out",
  outDir,
  "--with-images",
  "--runs-dir",
  runsDir,
]);

console.log(`\n✅ Hoàn tất demo! Mở thư mục: ${outDir}`);
