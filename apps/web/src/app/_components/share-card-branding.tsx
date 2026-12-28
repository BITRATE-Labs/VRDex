export function ShareCardWordmark() {
  return (
    <div
      style={{
        alignItems: "center",
        display: "flex",
        fontSize: 25,
        fontWeight: 700,
        letterSpacing: "0.18em",
      }}
    >
      <span style={{ color: "#8ed8ff", display: "flex" }}>VR</span>
      <span style={{ display: "flex" }}>DEX</span>
    </div>
  );
}

export function ShareCardAccent() {
  return <div style={{ background: "#8ed8ff", display: "flex", height: 4, width: 76 }} />;
}
