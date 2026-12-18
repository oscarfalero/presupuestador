// Interpret inline links only. The rest of the model's output remains plain text.
export function AssistantReplyText({ message }: { message: string }) {
  const parts: (string | React.JSX.Element)[] = [];
  let end = 0;
  for (const match of message.matchAll(/(?<![!\\])\[([^\[\]\r\n]+)\]\((https?:\/\/(?:[^\s<>()\\]|\([^\s<>()\\]*\))+)\)/gi)) {
    const [syntax, label, href] = match;
    if (!label.trim() || !URL.canParse(href)) continue;
    const url = new URL(href);
    if (url.username || url.password) continue;
    parts.push(message.slice(end, match.index), <a key={match.index} href={url.href} target="_blank" rel="noopener noreferrer"
      className="text-[#0000ee] underline underline-offset-4 dark:text-blue-300">{label}</a>);
    end = match.index + syntax.length;
  }
  parts.push(message.slice(end));
  return <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{parts}</p>;
}
