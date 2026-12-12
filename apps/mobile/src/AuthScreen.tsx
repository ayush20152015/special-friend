import { useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { LoginRequest, PASSWORD_MIN, SignupRequest } from "@sf/shared";
import { api, ApiRequestError } from "./api";

type Mode = "login" | "signup";

export function AuthScreen({ onAuthed, notice }: { onAuthed: () => void; notice?: string | null }) {
  const [mode, setMode] = useState<Mode>("signup");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setError(null);
    // Validate with the same schemas the server uses, so messages match.
    const parsed =
      mode === "signup"
        ? SignupRequest.safeParse({ email, password, displayName })
        : LoginRequest.safeParse({ email, password });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Check your details");
      return;
    }
    setBusy(true);
    try {
      if (mode === "signup") await api.signup(parsed.data as SignupRequest);
      else await api.login(parsed.data as LoginRequest);
      onAuthed();
    } catch (e) {
      setError(e instanceof ApiRequestError ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  };

  const switchMode = () => {
    setMode(mode === "login" ? "signup" : "login");
    setError(null);
  };

  return (
    <View style={styles.wrap}>
      <Text style={styles.title} accessibilityRole="header">{mode === "signup" ? "Create your account" : "Welcome back"}</Text>
      <Text style={styles.note}>Aanya is a fictional AI character, not a real person. Your chats are stored on the server.</Text>
      {notice ? <Text style={styles.notice}>{notice}</Text> : null}

      {mode === "signup" && (
        <>
          <Text style={styles.label}>Your name</Text>
          <TextInput style={styles.input} value={displayName} onChangeText={setDisplayName} placeholder="What should she call you?" maxLength={40} accessibilityLabel="Your name" />
        </>
      )}

      <Text style={styles.label}>Email</Text>
      <TextInput style={styles.input} value={email} onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address" autoComplete="email" placeholder="you@example.com" accessibilityLabel="Email" />

      <Text style={styles.label}>Password{mode === "signup" ? ` (at least ${PASSWORD_MIN} characters)` : ""}</Text>
      <TextInput
        style={styles.input}
        value={password}
        onChangeText={setPassword}
        secureTextEntry
        autoComplete={mode === "signup" ? "new-password" : "current-password"}
        onSubmitEditing={submit}
        accessibilityLabel="Password"
      />

      {error ? <Text style={styles.error} accessibilityLiveRegion="polite">{error}</Text> : null}

      <Pressable style={[styles.button, busy && styles.disabled]} disabled={busy} onPress={submit} accessibilityRole="button">
        {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.buttonText}>{mode === "signup" ? "Sign up" : "Log in"}</Text>}
      </Pressable>

      <Pressable onPress={switchMode} accessibilityRole="button">
        <Text style={styles.switch}>{mode === "signup" ? "Already have an account? Log in" : "New here? Create an account"}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, justifyContent: "center", padding: 24, gap: 8, maxWidth: 420, width: "100%", alignSelf: "center" },
  title: { fontSize: 26, fontWeight: "700", color: "#3a1d2b" },
  note: { fontSize: 14, color: "#7a5a68", marginBottom: 8 },
  notice: { fontSize: 14, color: "#3a1d2b", backgroundColor: "#fde4ec", padding: 8, borderRadius: 8 },
  label: { fontSize: 14, color: "#3a1d2b", marginTop: 8 },
  input: { height: 44, backgroundColor: "#fff", borderRadius: 12, paddingHorizontal: 12, fontSize: 16, borderWidth: 1, borderColor: "#f1d7de" },
  error: { color: "#c62828", fontSize: 14, marginTop: 4 },
  button: { height: 46, borderRadius: 23, backgroundColor: "#d6336c", justifyContent: "center", alignItems: "center", marginTop: 16 },
  disabled: { opacity: 0.6 },
  buttonText: { color: "#fff", fontWeight: "600", fontSize: 16 },
  switch: { color: "#d6336c", fontWeight: "600", textAlign: "center", marginTop: 12 },
});
