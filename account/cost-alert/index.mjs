// account/cost-alert/index.mjs - Sends AWS Budgets alerts through neon1-notify, because the budgets' own emails
// never reached either inbox.

import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";

const CONSOLE = "https://console.aws.amazon.com/costmanagement/home#/budgets/overview";
const lambda = new LambdaClient({});


// The notice for one budget message. AWS writes plain text; its "You requested" paragraph says what crossed what
export function notice(sns) {
  const body = String(sns.Message ?? "");
  const said = body.match(/You requested[\s\S]*?(?=\n\s*\n|$)/)?.[0] ?? body;
  return {
    severity: "important",
    title: sns.Subject || "AWS budget alert",
    text: said.replace(/\s+/g, " ").trim() || "An AWS budget passed its alert threshold.",
    url: CONSOLE,
    source: "budgets",
    // A redelivered message is sent once
    dedupeKey: sns.MessageId,
  };
}


export async function handler(event) {
  for (const record of event.Records) {
    const out = await lambda.send(new InvokeCommand({ FunctionName: process.env.NOTIFY_FUNCTION, Payload: Buffer.from(JSON.stringify(notice(record.Sns))) }));
    // A failed send throws, so SNS tries again
    const result = JSON.parse(Buffer.from(out.Payload ?? []).toString() || "{}");
    if (out.FunctionError || result.delivered?.email === "error") throw new Error("neon1-notify did not send the email");
    console.log(JSON.stringify({ event: "cost_notice", delivered: result.delivered }));
  }
}
