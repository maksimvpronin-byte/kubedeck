// Show the actual options but never construct shell text that could fall back
// to the user's unrelated kubectl context when pasted outside KubeDeck.
export function DeleteOptions({ flags, t }: { flags: string[]; t: (key: string) => string }) {
  return (
    <div className="command-preview-block" aria-label={t("bulkDelete.options")}>
      <strong>{t("bulkDelete.options")}</strong>
      <p className="muted">{t("bulkDelete.selectedClusterOnly")}</p>
      <pre>{flags.join(" ")}</pre>
    </div>
  );
}
