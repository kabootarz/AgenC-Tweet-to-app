import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeDeliverable, instructionTargetsTask, logsShowSettlement } from "../src/watcher.js";

const P = "HJsZ53Zb27b8QMRbQpuDngE44AdwCGxvEZr61Zmxw1xK";

test("receipt: only an AgenC accept / auto-accept counts", () => {
  assert.equal(logsShowSettlement([`Program ${P} invoke [1]`, "Program log: Instruction: AcceptTaskResult"], P), true);
  assert.equal(logsShowSettlement([`Program ${P} invoke [1]`, "Program log: Instruction: AutoAcceptTaskResult"], P), true);
  // Another program printing the same text, with AgenC merely invoked elsewhere, does not count.
  assert.equal(
    logsShowSettlement([`Program ${P} invoke [1]`, "Program log: Instruction: SetTaskJobSpec", "Program Evil111 invoke [1]", "Program log: Instruction: AcceptTaskResult"], P),
    false,
  );
});

test("deliverable decoding rejects binary data", () => {
  assert.equal(decodeDeliverable(new TextEncoder().encode("https://example.com/app\0\0")), "https://example.com/app");
  assert.equal(decodeDeliverable([0, 1, 2, 3, 200, 201]), null);
});

test("receipt: the AgenC instruction must be for THIS task", () => {
  const tx = (first: string) => ({
    transaction: { message: { accountKeys: ["Payer", P, "TaskA", "TaskB"], instructions: [{ programIdIndex: 1, accounts: [first === "TaskA" ? 2 : 3, 0] }] } },
    meta: null,
  });
  assert.equal(instructionTargetsTask(tx("TaskA"), P, "TaskA"), true);
  assert.equal(instructionTargetsTask(tx("TaskB"), P, "TaskA"), false, "task only appears as an extra account");
});
