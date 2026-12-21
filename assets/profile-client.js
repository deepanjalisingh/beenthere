export async function accountRequest(action, { method = "GET", body } = {}) {
  const response = await fetch(
    `/api/account?action=${encodeURIComponent(action)}`,
    {
      method,
      credentials: "same-origin",
      cache: "no-store",
      ...(body !== undefined
        ? {
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }
        : {}),
    },
  );
  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error(
      "The account service returned an invalid response. Please try again.",
    );
  }
  if (!response.ok)
    throw new Error(data.error || "Request failed. Please try again.");
  return data;
}
