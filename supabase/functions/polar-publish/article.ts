const regions = new Set([
  "dry-valleys",
  "station-1810",
  "port-lockroy",
  "inaccessibility",
]);
export const validPath = (path: unknown): path is string =>
  typeof path === "string" &&
  path.length < 220 &&
  /^(?:[\p{L}\p{N}][\p{L}\p{N}_-]*\/)*[\p{L}\p{N}][\p{L}\p{N}_.-]*\.md$/u.test(
    path
  );

export function article(
  data: Record<string, unknown>,
  previous: Record<string, unknown>,
  now: string
) {
  const { title, body, region, tags, description } = data;
  if (
    data.kind !== "draft" ||
    data.trashed !== false ||
    typeof title !== "string" ||
    !title.trim() ||
    title.length > 160 ||
    typeof body !== "string" ||
    !body.trim() ||
    body.length > 350000 ||
    typeof region !== "string" ||
    !regions.has(region) ||
    typeof tags !== "string" ||
    tags.length > 240 ||
    typeof description !== "string" ||
    description.length > 400
  )
    throw Error("invalid");
  const labels = [
    ...new Set(
      tags
        .split(/[,，、]/)
        .map(t => t.trim())
        .filter(Boolean)
    ),
  ];
  const metadata = {
    ...previous,
    title: title.trim(),
    description:
      description.trim() ||
      body
        .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
        .replace(/\s+/g, " ")
        .slice(0, 130) ||
      title.trim(),
    pubDatetime: previous.pubDatetime ?? now,
    ...(previous.pubDatetime ? { modDatetime: now } : {}),
    region,
    tags: labels.length ? labels : ["日常"],
    draft: false,
    featured: previous.featured ?? false,
  };
  return { metadata, body };
}
