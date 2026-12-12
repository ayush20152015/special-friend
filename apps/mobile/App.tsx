import { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  SafeAreaView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { StatusBar } from "expo-status-bar";
import { MAX_MESSAGE_LENGTH, type ChatMessage, type HealthResponse } from "@sf/shared";

const API_URL = process.env.EXPO_PUBLIC_API_URL ?? "http://localhost:4000";

type Health = "checking" | "online" | "offline";

export default function App() {
  const [health, setHealth] = useState<Health>("checking");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");

  const checkHealth = useCallback(async () => {
    setHealth("checking");
    try {
      const res = await fetch(`${API_URL}/health`);
      const body = (await res.json()) as HealthResponse;
      setHealth(res.ok && body.status === "ok" ? "online" : "offline");
    } catch {
      setHealth("offline");
    }
  }, []);

  useEffect(() => {
    checkHealth();
  }, [checkHealth]);

  // M0: messages stay on the device. M1 sends them to the server and the LLM.
  const send = () => {
    const content = draft.trim();
    if (!content) return;
    setMessages((m) => [
      ...m,
      { id: String(Date.now()), role: "user", content, createdAt: new Date().toISOString() },
    ]);
    setDraft("");
  };

  return (
    <SafeAreaView style={styles.root}>
      <StatusBar style="dark" />
      <View style={styles.header}>
        <Text style={styles.title} accessibilityRole="header">Special Friend</Text>
        <Text style={styles.subtitle}>An AI character — not a real person</Text>
        <Pressable onPress={checkHealth} accessibilityLabel="Server status, tap to recheck">
          <Text style={[styles.status, health === "offline" && styles.statusBad]}>
            {health === "checking" ? "Connecting…" : health === "online" ? "● Server online" : "● Server offline — tap to retry"}
          </Text>
        </Pressable>
      </View>

      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        {health === "checking" && messages.length === 0 ? (
          <ActivityIndicator style={styles.flex} />
        ) : (
          <FlatList
            style={styles.flex}
            contentContainerStyle={messages.length === 0 ? styles.emptyWrap : styles.list}
            data={messages}
            keyExtractor={(m) => m.id}
            ListEmptyComponent={<Text style={styles.empty}>Say hi to start chatting 👋</Text>}
            renderItem={({ item }) => (
              <View style={[styles.bubble, item.role === "user" ? styles.mine : styles.theirs]}>
                <Text style={item.role === "user" ? styles.mineText : styles.theirsText}>{item.content}</Text>
              </View>
            )}
          />
        )}

        <View style={styles.composer}>
          <TextInput
            style={styles.input}
            value={draft}
            onChangeText={setDraft}
            placeholder="Message…"
            maxLength={MAX_MESSAGE_LENGTH}
            multiline
            accessibilityLabel="Message input"
          />
          <Pressable
            style={[styles.send, !draft.trim() && styles.sendDisabled]}
            onPress={send}
            disabled={!draft.trim()}
            accessibilityRole="button"
            accessibilityLabel="Send message"
          >
            <Text style={styles.sendText}>Send</Text>
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#fff7f9" },
  flex: { flex: 1 },
  header: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 8, borderBottomWidth: 1, borderColor: "#f1d7de" },
  title: { fontSize: 22, fontWeight: "700", color: "#3a1d2b" },
  subtitle: { fontSize: 13, color: "#7a5a68", marginTop: 2 },
  status: { fontSize: 13, color: "#2e7d32", marginTop: 6 },
  statusBad: { color: "#c62828" },
  list: { padding: 12, gap: 8 },
  emptyWrap: { flexGrow: 1, alignItems: "center", justifyContent: "center" },
  empty: { fontSize: 16, color: "#7a5a68" },
  bubble: { maxWidth: "80%", paddingVertical: 8, paddingHorizontal: 12, borderRadius: 16 },
  mine: { alignSelf: "flex-end", backgroundColor: "#d6336c" },
  theirs: { alignSelf: "flex-start", backgroundColor: "#ffffff", borderWidth: 1, borderColor: "#f1d7de" },
  mineText: { color: "#fff", fontSize: 16 },
  theirsText: { color: "#3a1d2b", fontSize: 16 },
  composer: { flexDirection: "row", alignItems: "flex-end", padding: 8, gap: 8, borderTopWidth: 1, borderColor: "#f1d7de" },
  input: { flex: 1, minHeight: 44, maxHeight: 120, backgroundColor: "#fff", borderRadius: 22, paddingHorizontal: 14, paddingVertical: 10, fontSize: 16, borderWidth: 1, borderColor: "#f1d7de" },
  send: { height: 44, paddingHorizontal: 18, borderRadius: 22, backgroundColor: "#d6336c", justifyContent: "center" },
  sendDisabled: { opacity: 0.4 },
  sendText: { color: "#fff", fontWeight: "600", fontSize: 16 },
});
