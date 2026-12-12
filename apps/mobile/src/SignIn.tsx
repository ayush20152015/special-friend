import { useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { NAME_PATTERN, type Credentials } from "./api";

export function SignIn({ onSubmit, error }: { onSubmit: (c: Credentials) => void; error?: string | null }) {
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const nameOk = NAME_PATTERN.test(name.trim());

  return (
    <View style={styles.wrap}>
      <Text style={styles.title} accessibilityRole="header">Welcome 👋</Text>
      <Text style={styles.note}>
        This is an early test version. Aanya is a fictional AI character, not a real person. Your chat is
        stored on the server.
      </Text>

      <Text style={styles.label}>Your name (letters, numbers, _ or -)</Text>
      <TextInput style={styles.input} value={name} onChangeText={setName} autoCapitalize="none" placeholder="e.g. ayush" accessibilityLabel="Your name" />

      <Text style={styles.label}>Access code</Text>
      <TextInput style={styles.input} value={code} onChangeText={setCode} autoCapitalize="none" secureTextEntry placeholder="Ask the app owner" accessibilityLabel="Access code" />

      {error ? <Text style={styles.error}>{error}</Text> : null}
      {!nameOk && name.length > 0 ? <Text style={styles.error}>Name must be 3–40 letters, numbers, _ or -</Text> : null}

      <Pressable
        style={[styles.button, !nameOk && styles.disabled]}
        disabled={!nameOk}
        onPress={() => onSubmit({ name: name.trim(), accessCode: code.trim() || undefined })}
        accessibilityRole="button"
      >
        <Text style={styles.buttonText}>Start chatting</Text>
      </Pressable>
      <Text style={styles.small}>Using the same name later brings back the same chat.</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, justifyContent: "center", padding: 24, gap: 8, maxWidth: 420, width: "100%", alignSelf: "center" },
  title: { fontSize: 26, fontWeight: "700", color: "#3a1d2b" },
  note: { fontSize: 14, color: "#7a5a68", marginBottom: 12 },
  label: { fontSize: 14, color: "#3a1d2b", marginTop: 8 },
  input: { height: 44, backgroundColor: "#fff", borderRadius: 12, paddingHorizontal: 12, fontSize: 16, borderWidth: 1, borderColor: "#f1d7de" },
  error: { color: "#c62828", fontSize: 14 },
  button: { height: 46, borderRadius: 23, backgroundColor: "#d6336c", justifyContent: "center", alignItems: "center", marginTop: 16 },
  disabled: { opacity: 0.4 },
  buttonText: { color: "#fff", fontWeight: "600", fontSize: 16 },
  small: { fontSize: 12, color: "#7a5a68", textAlign: "center", marginTop: 4 },
});
