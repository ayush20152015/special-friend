import { useCallback, useEffect, useRef, useState } from "react";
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
import { MAX_MESSAGE_LENGTH, type ChatMessage } from "@sf/shared";
import { api, ApiRequestError, hasSession, logout } from "./src/api";
import { AuthScreen } from "./src/AuthScreen";

type LoadState = { kind: "loading" } | { kind: "ready" } | { kind: "error"; message: string };

export default function App() {
  const [signedIn, setSignedIn] = useState(hasSession);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [load, setLoad] = useState<LoadState>({ kind: "loading" });
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [characterName, setCharacterName] = useState("Special Friend");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [typing, setTyping] = useState(false);
  // Set when the user message was saved but the reply failed; offers a retry.
  const [replyError, setReplyError] = useState<string | null>(null);
  const listRef = useRef<FlatList<ChatMessage>>(null);

  const start = useCallback(async () => {
    setLoad({ kind: "loading" });
    try {
      const { conversation } = await api.conversation();
      const { messages } = await api.messages(conversation.id);
      setConversationId(conversation.id);
      setCharacterName(conversation.characterName);
      setMessages(messages);
      setReplyError(messages.at(-1)?.role === "user" ? "She hasn't replied to your last message." : null);
      setLoad({ kind: "ready" });
    } catch (e) {
      if (e instanceof ApiRequestError && e.status === 401) {
        // Expired or invalid session.
        logout();
        setAuthNotice("Please log in again.");
        setSignedIn(false);
        return;
      }
      setLoad({ kind: "error", message: e instanceof ApiRequestError ? e.message : "Something went wrong" });
    }
  }, []);

  useEffect(() => {
    if (signedIn) start();
  }, [signedIn, start]);

  const onAuthed = () => {
    setAuthNotice(null);
    setMessages([]);
    setSignedIn(true);
  };

  const signOut = () => {
    logout();
    setConversationId(null);
    setMessages([]);
    setSignedIn(false);
  };

  const send = async () => {
    const content = draft.trim();
    if (!content || !conversationId || typing) return;
    const tempId = `temp-${Date.now()}`;
    setMessages((m) => [...m, { id: tempId, role: "user", content, createdAt: new Date().toISOString() }]);
    setDraft("");
    setReplyError(null);
    setTyping(true);
    try {
      const { userMessage, reply } = await api.send(conversationId, content);
      setMessages((m) => [...m.filter((x) => x.id !== tempId), userMessage, reply]);
    } catch (e) {
      const err = e instanceof ApiRequestError ? e : null;
      if (err?.status === 401) {
        setMessages((m) => m.filter((x) => x.id !== tempId));
        logout();
        setAuthNotice("Your session expired. Please log in again.");
        setSignedIn(false);
        return;
      }
      if (err && err.code.startsWith("llm_")) {
        // The server saved the message; only the reply failed.
        setReplyError(err.message);
      } else {
        // Message did not reach the server: take it back out and restore the draft.
        setMessages((m) => m.filter((x) => x.id !== tempId));
        setDraft(content);
        setReplyError(err?.message ?? "Message not sent");
      }
    } finally {
      setTyping(false);
    }
  };

  const retry = async () => {
    if (!conversationId) return;
    setReplyError(null);
    setTyping(true);
    try {
      const { reply } = await api.retry(conversationId);
      setMessages((m) => [...m, reply]);
    } catch (e) {
      setReplyError(e instanceof ApiRequestError ? e.message : "Still couldn't reply");
    } finally {
      setTyping(false);
    }
  };

  const canRetry = replyError !== null && messages.at(-1)?.role === "user" && !messages.at(-1)!.id.startsWith("temp-");

  return (
    <View style={styles.page}>
    <SafeAreaView style={styles.root}>
      <StatusBar style="dark" />
      <View style={styles.header}>
        <Text style={styles.title} accessibilityRole="header">{characterName}</Text>
        <Text style={styles.subtitle}>AI character · not a real person</Text>
        {signedIn && (
          <Pressable onPress={signOut} accessibilityRole="button" style={styles.signOut}>
            <Text style={styles.signOutText}>Log out</Text>
          </Pressable>
        )}
      </View>

      {!signedIn ? (
        <AuthScreen onAuthed={onAuthed} notice={authNotice} />
      ) : load.kind === "loading" ? (
        <ActivityIndicator style={styles.flex} accessibilityLabel="Loading conversation" />
      ) : load.kind === "error" ? (
        <View style={styles.center}>
          <Text style={styles.errorText}>{load.message}</Text>
          <Pressable style={styles.button} onPress={start} accessibilityRole="button">
            <Text style={styles.buttonText}>Try again</Text>
          </Pressable>
        </View>
      ) : (
        <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === "ios" ? "padding" : undefined}>
          <FlatList
            ref={listRef}
            style={styles.flex}
            contentContainerStyle={messages.length === 0 ? styles.center : styles.list}
            data={messages}
            keyExtractor={(m) => m.id}
            onContentSizeChange={() => listRef.current?.scrollToEnd({ animated: true })}
            ListEmptyComponent={<Text style={styles.empty}>Say hi to {characterName} 👋</Text>}
            renderItem={({ item }) => (
              <View style={[styles.bubble, item.role === "user" ? styles.mine : styles.theirs]}>
                <Text style={item.role === "user" ? styles.mineText : styles.theirsText}>{item.content}</Text>
              </View>
            )}
            ListFooterComponent={
              <>
                {typing && <Text style={styles.typing} accessibilityLiveRegion="polite">{characterName} is typing…</Text>}
                {replyError && (
                  <View style={styles.errorRow} accessibilityLiveRegion="polite">
                    <Text style={styles.errorText}>{replyError}</Text>
                    {canRetry && (
                      <Pressable onPress={retry} accessibilityRole="button" accessibilityLabel="Retry reply">
                        <Text style={styles.retry}>Retry</Text>
                      </Pressable>
                    )}
                  </View>
                )}
              </>
            }
          />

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
              style={[styles.button, (!draft.trim() || typing) && styles.disabled]}
              onPress={send}
              disabled={!draft.trim() || typing}
              accessibilityRole="button"
              accessibilityLabel="Send message"
            >
              <Text style={styles.buttonText}>Send</Text>
            </Pressable>
          </View>
        </KeyboardAvoidingView>
      )}
    </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  // Full-page background; on wide screens (web) the chat column is centered and capped at 720px.
  page: { flex: 1, alignSelf: "stretch", backgroundColor: "#fff7f9", alignItems: "center" },
  root: { flex: 1, width: "100%", maxWidth: 720, backgroundColor: "#fff7f9" },
  flex: { flex: 1 },
  center: { flexGrow: 1, alignItems: "center", justifyContent: "center", gap: 12, padding: 24 },
  signOut: { position: "absolute", right: 16, top: 16 },
  signOutText: { color: "#d6336c", fontWeight: "600" },
  header: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 8, borderBottomWidth: 1, borderColor: "#f1d7de" },
  title: { fontSize: 22, fontWeight: "700", color: "#3a1d2b" },
  subtitle: { fontSize: 13, color: "#7a5a68", marginTop: 2 },
  list: { padding: 12, gap: 8 },
  empty: { fontSize: 16, color: "#7a5a68" },
  bubble: { maxWidth: "80%", paddingVertical: 8, paddingHorizontal: 12, borderRadius: 16 },
  mine: { alignSelf: "flex-end", backgroundColor: "#d6336c" },
  theirs: { alignSelf: "flex-start", backgroundColor: "#ffffff", borderWidth: 1, borderColor: "#f1d7de" },
  mineText: { color: "#fff", fontSize: 16 },
  theirsText: { color: "#3a1d2b", fontSize: 16 },
  typing: { color: "#7a5a68", fontStyle: "italic", marginTop: 4 },
  errorRow: { flexDirection: "row", alignItems: "center", gap: 12, marginTop: 6 },
  errorText: { color: "#c62828", fontSize: 14, textAlign: "center" },
  retry: { color: "#d6336c", fontWeight: "700", fontSize: 14 },
  composer: { flexDirection: "row", alignItems: "flex-end", padding: 8, gap: 8, borderTopWidth: 1, borderColor: "#f1d7de" },
  input: { flex: 1, minHeight: 44, maxHeight: 120, backgroundColor: "#fff", borderRadius: 22, paddingHorizontal: 14, paddingVertical: 10, fontSize: 16, borderWidth: 1, borderColor: "#f1d7de" },
  button: { height: 44, paddingHorizontal: 18, borderRadius: 22, backgroundColor: "#d6336c", justifyContent: "center" },
  disabled: { opacity: 0.4 },
  buttonText: { color: "#fff", fontWeight: "600", fontSize: 16 },
});
