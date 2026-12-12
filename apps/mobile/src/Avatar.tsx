import { Image, StyleSheet, Text, View, type ImageSourcePropType } from "react-native";
import { colors } from "./theme";

/**
 * The character's profile picture: an original AI-generated portrait (made in Canva for this app).
 * To change it, replace apps/mobile/assets/avatar.jpg. Set PHOTO to null to fall back to a monogram.
 */
const PHOTO: ImageSourcePropType | null = require("../assets/avatar.jpg");

export function Avatar({ name, size = 40 }: { name: string; size?: number }) {
  const box = { width: size, height: size, borderRadius: size / 2 };
  if (PHOTO) {
    return <Image source={PHOTO} style={[styles.base, box]} accessibilityLabel={`${name}'s profile picture`} />;
  }
  return (
    <View style={[styles.base, styles.mono, box]} accessibilityLabel={`${name}'s profile picture`}>
      <Text style={[styles.letter, { fontSize: size * 0.45 }]}>{name.charAt(0).toUpperCase()}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  base: { borderWidth: 2, borderColor: colors.accent, overflow: "hidden" },
  mono: { backgroundColor: "#5a2340", alignItems: "center", justifyContent: "center" },
  letter: { color: colors.onAccent, fontWeight: "700" },
});
