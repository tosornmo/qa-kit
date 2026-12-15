export function validateOpenAIConfig(model, key) {
  if (typeof model !== "string" || !/^[a-zA-Z0-9._:-]{1,128}$/.test(model)) throw new Error("Specify a valid OpenAI model using --model.");
  if (typeof key !== "string" || !key.trim()) throw new Error("Set OPENAI_API_KEY through your runtime secret manager.");
}

export async function openaiJSON({ model, key, instructions, input, format, maxOutputTokens, label, request = fetch }) {
  validateOpenAIConfig(model, key);
  let response;
  try {
    response = await request("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model, store: false, max_output_tokens: maxOutputTokens, text: { format },
        input: [{ role: "developer", content: instructions }, { role: "user", content: input }],
      }),
      signal: AbortSignal.timeout(60000),
      redirect: "error",
    });
  } catch (error) {
    throw new Error(`OpenAI request failed (${error.name}); no ${label} was produced.`, { cause: error });
  }
  if (!response.ok) throw new Error(`OpenAI returned HTTP ${response.status}; no ${label} was produced.`);
  let data;
  try { data = await response.json(); }
  catch { throw new Error(`OpenAI returned an invalid response; no ${label} was produced.`); }
  if (!data || data.status !== "completed" || !Array.isArray(data.output)) throw new Error(`OpenAI did not complete the ${label}.`);
  const parts = data.output.flatMap((item) => item?.type === "message" && Array.isArray(item.content) ? item.content : []);
  if (parts.some((part) => part?.type === "refusal")) throw new Error(`OpenAI declined to produce a ${label}.`);
  const output = parts.filter((part) => part?.type === "output_text" && typeof part.text === "string").map((part) => part.text).join("");
  try { return JSON.parse(output); }
  catch { throw new Error(`OpenAI returned an invalid ${label}.`); }
}
