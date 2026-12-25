import Ionicons from '@expo/vector-icons/Ionicons';
import { memo } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { useStudio } from '../store/StudioContext';
import { colors, spacing } from '../theme';
import { AudioRegionPicker } from './AudioRegionPicker';
import { Sheet } from './Sheet';

interface TrackSheetProps {
  visible: boolean;
  onClose: () => void;
  onPickTrack: () => void;
}

/** Track sheet: which song, and which part of it (the AudioRegionPicker). */
/** Memoized: the camera screen re-renders at 10Hz while recording;
 *  with stable callbacks this sheet (and its waveform picker) bails
 *  out unless visibility or the studio context actually changes. */
export const TrackSheet = memo(function TrackSheet({ visible, onClose, onPickTrack }: TrackSheetProps) {
  const { track, songLibrary, applyLibrarySong, deleteSongLibraryEntry } = useStudio();
  return (
    <Sheet visible={visible} onClose={onClose} title="Choose Song">
      {/* Scrollable: picker + confirm + a long song library overflow
          the sheet's 82% max-height, and without this the confirm
          button / library rows sat unreachable below the fold.
          flexShrink bounds the ScrollView inside the sheet. */}
      <ScrollView style={styles.scroll} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
      {visible && track ? (
        <>
          <View style={styles.trackRow}>
            <Ionicons name="musical-notes" size={19} color={colors.accent} />
            <Text style={styles.trackName} numberOfLines={1}>
              {track.name}
            </Text>
            <Pressable onPress={onPickTrack} hitSlop={12} accessibilityRole="button" accessibilityLabel="Change track">
              <Text style={styles.change}>Change</Text>
            </Pressable>
          </View>
          <Text style={styles.sectionLabel}>Choose the part</Text>
          <AudioRegionPicker />
          {/* The region is stored live as the handles move; this is
              the explicit confirm that closes the sheet — on first
              pick and on every later change via the notes icon. */}
          <Pressable style={styles.confirmButton} onPress={onClose} accessibilityRole="button" accessibilityLabel="Use this part">
            <Text style={styles.confirmButtonText}>Use this part</Text>
          </Pressable>
        </>
      ) : (
        <>
          <Text style={styles.empty}>
            No track yet. Add an audio file and MVMT will play it while you record, so every take lines up.
          </Text>
          <Pressable style={styles.addButton} onPress={onPickTrack} accessibilityRole="button" accessibilityLabel="Add a track">
            <Ionicons name="add" size={18} color="#000000" />
            <Text style={styles.addButtonText}>Add a track</Text>
          </Pressable>
        </>
      )}
      {visible && songLibrary.length > 0 ? (
        <>
          <Text style={styles.sectionLabel}>Song library</Text>
          {songLibrary.map((entry) => (
            <View key={entry.key} style={styles.libraryRow}>
              <Pressable
                style={styles.libraryMain}
                onPress={() => applyLibrarySong(entry)}
                accessibilityRole="button"
                accessibilityLabel={`Use ${entry.name} with its saved lyrics`}>
                <Ionicons name="library" size={17} color={colors.accent} />
                <View style={styles.libraryText}>
                  <Text style={styles.libraryName} numberOfLines={1}>
                    {entry.name}
                  </Text>
                  <Text style={styles.libraryMeta}>
                    Lyrics saved · {entry.lyrics.lines.length} {entry.lyrics.lines.length === 1 ? 'line' : 'lines'}
                  </Text>
                </View>
              </Pressable>
              <Pressable
                onPress={() => deleteSongLibraryEntry(entry.key)}
                hitSlop={14}
                accessibilityRole="button"
                accessibilityLabel={`Remove ${entry.name} from the library`}>
                <Ionicons name="trash-outline" size={17} color={colors.labelSecondary} />
              </Pressable>
            </View>
          ))}
          <Text style={styles.libraryHint}>
            Picking a library song loads its audio with the lyrics you already fixed for it.
          </Text>
        </>
      ) : null}
      </ScrollView>
    </Sheet>
  );
});

const styles = StyleSheet.create({
  scroll: { flexShrink: 1 },
  trackRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: '#2C2C2E',
    borderRadius: 14,
    padding: spacing.md,
  },
  trackName: { flex: 1, color: '#FFFFFF', fontSize: 16, fontWeight: '600' },
  change: { color: colors.accent, fontSize: 15, fontWeight: '600' },
  sectionLabel: {
    fontSize: 17,
    fontWeight: '600',
    color: '#FFFFFF',
    marginTop: spacing.xl,
    marginBottom: spacing.md,
  },
  empty: { color: colors.labelSecondary, fontSize: 15, lineHeight: 21 },
  addButton: {
    marginTop: spacing.lg,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: colors.accent,
    borderRadius: 14,
    paddingVertical: 14,
  },
  addButtonText: { color: '#000000', fontSize: 16, fontWeight: '600' },
  confirmButton: {
    marginTop: spacing.lg,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accent,
    borderRadius: 14,
    paddingVertical: 14,
  },
  confirmButtonText: { color: '#000000', fontSize: 16, fontWeight: '600' },
  libraryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: '#2C2C2E',
    borderRadius: 14,
    padding: spacing.md,
    marginBottom: spacing.sm,
  },
  libraryMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  libraryText: { flex: 1, gap: 2 },
  libraryName: { color: '#FFFFFF', fontSize: 16, fontWeight: '500' },
  libraryMeta: { color: 'rgba(255,255,255,0.55)', fontSize: 13 },
  libraryHint: { color: colors.labelSecondary, fontSize: 12, lineHeight: 17, marginTop: 2 },
});
