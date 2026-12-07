/** How to switch AI features on (D14: the app boots without a key). */
export function AiKeySteps() {
  return (
    <ol className="kb-steps-list">
      <li>
        Copy <code>.env.example</code> to <code>.env</code> in the project root.
      </li>
      <li>
        Set <code>GOOGLE_API_KEY</code> to your Gemini API key.
      </li>
      <li>
        Restart with <code>docker compose up -d</code>.
      </li>
    </ol>
  );
}
