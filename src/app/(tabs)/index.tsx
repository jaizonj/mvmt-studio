import Ionicons from '@expo/vector-icons/Ionicons';
import { Image } from 'expo-image';
import { router, usePathname } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { hapticSelection } from '../../lib/haptics';
import { projectResumeRoute, projectStageLabel } from '../../lib/projectResume';
import { getCachedThumbnail, loadThumbnails } from '../../lib/thumbnails';
import { useStudio } from '../../store/StudioContext';
import { colors, formatTime, radius, spacing, type as typeScale } from '../../theme';
import type { Project } from '../../types';

/**
 * Studio home — dark redesign (mvmt-redesign-dark-v2/01-studio-home).
 * Black, media-dominant, four groups only: wordmark, one large recent
 * project, one teal New Video button, and the tab bar. No settings
 * gear and no Recent list here — Projects and Settings are tabs.
 */

/** First take's opening frame, loaded once and cached (same source ProjectCard uses). */
function useProjectThumbnail(project: Project | null) {
  const thumbUri = project?.takes[0]?.uri;
  const [, setThumbTick] = useState(0);

  useEffect(() => {
    if (!thumbUri) return;
    if (getCachedThumbnail(thumbUri, 0) !== undefined) return;
    let alive = true;
    loadThumbnails(thumbUri, [0]).then(() => {
      if (alive) setThumbTick((n) => n + 1);
    });
    return () => {
      alive = false;
    };
  }, [thumbUri]);

  return thumbUri ? getCachedThumbnail(thumbUri, 0) : null;
}

/** Song-region length for the hero meta line, when known. */
function projectDuration(project: Project): number | null {
  return project.trackRegion.durationSeconds ?? project.track?.durationSeconds ?? null;
}

/**
 * Cold-launch routing fires once per JS session (module scope, not
 * a component ref): a remount of the Studio tab — navigation reset,
 * Fast Refresh — must not bounce the user back into Record after
 * they deliberately backed out to Studio.
 */
let coldLaunchRouted = false;

export default function StudioHome() {
  const pathname = usePathname();
  const insets = useSafeAreaInsets();
  const studio = useStudio();
  const { activeProject, projects, hydrated } = studio;
  // RECENT hero = most recent project WITH content (populated QA
  // P1). Cold launch deliberately makes a fresh empty project the
  // active one, so keying the hero off activeProject showed
  // "Untitled project" with a placeholder while the real cut sat
  // buried in Projects. The fresh project still opens in Record;
  // it just never headlines Studio until it has a song or a take.
  const heroProject =
    projects
      .filter((project) => project.takes.length > 0 || project.track !== null)
      .reduce<Project | null>(
        (latest, project) => (!latest || project.updatedAt >= latest.updatedAt ? project : latest),
        null,
      );
  const heroThumb = useProjectThumbnail(heroProject);

  // Open straight into the camera (Jaizon, 2026-11-09: "the app
  // doesn't open with the camera running"). With an active project,
  // a cold launch lands in its Record screen — camera live,
  // Snapchat-style. Once per mount: backing out to Studio to look
  // at projects must not bounce straight back in.
  useEffect(() => {
    if (!hydrated || !activeProject || coldLaunchRouted) return;
    // A deep link that landed on a project screen (or another tab)
    // is the user's destination — never hijack it into Record, and
    // decide once: a later first visit to Studio must not bounce
    // into the camera either.
    coldLaunchRouted = true;
    if (pathname !== '/') return;
    // Jaizon (2026-11-09): open to a FRESH project, not the most
    // recent. If the restored active project has content (takes or
    // a track), start a new one for this session — the old project
    // stays untouched in Projects. An untouched project is already
    // fresh, so reuse it: launches must not pile up empties.
    const hasContent = activeProject.takes.length > 0 || activeProject.track !== null;
    if (hasContent) studio.createProject();
    router.push('/project/record');
  }, [hydrated, activeProject, studio, pathname]);

  const startNewProject = () => {
    // Reuse an untouched active project instead of piling up
    // identical empties on every New Video tap.
    const untouched =
      activeProject && activeProject.takes.length === 0 && activeProject.track === null;
    if (!untouched) studio.createProject();
    router.push('/project/record');
  };

  const openProject = (project: Project) => {
    hapticSelection();
    studio.openProject(project.id);
    // Quick resume: land where the work left off (Editor once takes
    // exist, Record before that) instead of always the camera. The
    // cold-launch fresh-camera behaviour above is untouched.
    router.push(projectResumeRoute(project));
  };

  // No project with content yet (none at all, or only the fresh
  // empty one) — the first-video empty state, not an Untitled hero.
  const isEmpty = hydrated && heroProject === null;
  const heroDuration = heroProject ? projectDuration(heroProject) : null;

  return (
    <ScrollView
      style={styles.root}
      contentContainerStyle={{ paddingTop: insets.top + spacing.xl, paddingBottom: spacing.xxxl }}>
      <View style={styles.header}>
        <View accessibilityLabel="MVMT Studio">
          <Text style={styles.wordmark}>MVMT</Text>
          <Text style={styles.wordmarkSub}>STUDIO</Text>
        </View>
      </View>

      {isEmpty ? (
        <View style={styles.empty}>
          <Text style={styles.emptyTitle}>Make your first music video</Text>
          <Text style={styles.emptyBody}>
            Pick a song, record yourself performing it, and MVMT cuts the takes together for you.
          </Text>
          <NewVideoButton onPress={startNewProject} />
        </View>
      ) : (
        <>
          {hydrated && heroProject ? (
            <Pressable
              onPress={() => openProject(heroProject)}
              accessibilityRole="button"
              accessibilityLabel={`Continue ${heroProject.name}. ${projectStageLabel(heroProject)}`}
              style={({ pressed }) => [styles.hero, pressed && styles.heroPressed]}>
              {heroThumb ? (
                <Image source={heroThumb} style={styles.heroImage} contentFit="cover" transition={150} />
              ) : (
                <View style={[styles.heroImage, styles.heroPlaceholder]}>
                  <Ionicons name="musical-notes" size={40} color={colors.labelTertiary} />
                </View>
              )}
              <View style={styles.recentBadge}>
                <Text style={styles.recentBadgeText}>RECENT</Text>
              </View>
              <View style={styles.heroMeta}>
                <Text style={styles.heroName} numberOfLines={1}>
                  {heroProject.name}
                  {heroDuration !== null ? ` · ${formatTime(heroDuration)}` : ''}
                </Text>
              </View>
            </Pressable>
          ) : null}

          <View style={styles.cta}>
            <NewVideoButton onPress={startNewProject} />
          </View>
        </>
      )}
    </ScrollView>
  );
}

/** The one primary action: full-width teal pill (accent token). */
function NewVideoButton({ onPress }: { onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel="New Video"
      style={({ pressed }) => [styles.newVideo, pressed && styles.newVideoPressed]}>
      <Ionicons name="add" size={22} color={colors.onAccent} />
      <Text style={styles.newVideoLabel}>New Video</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.base },

  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingHorizontal: spacing.xl,
    marginBottom: spacing.xxxl,
  },
  wordmark: { fontSize: 34, fontWeight: '500', letterSpacing: 1, color: colors.label, lineHeight: 38 },
  wordmarkSub: { fontSize: 11, fontWeight: '500', letterSpacing: 6, color: colors.labelSecondary, marginTop: 2 },

  hero: {
    marginHorizontal: spacing.xl,
    borderRadius: radius.sheet,
    overflow: 'hidden',
    backgroundColor: colors.card,
  },
  heroPressed: { opacity: 0.92 },
  heroImage: { width: '100%', aspectRatio: 0.86 },
  heroPlaceholder: { alignItems: 'center', justifyContent: 'center', backgroundColor: colors.elevated },
  recentBadge: {
    position: 'absolute',
    top: spacing.md,
    right: spacing.md,
    backgroundColor: colors.material,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: 4,
  },
  recentBadgeText: { fontSize: 11, fontWeight: '600', letterSpacing: 1.2, color: colors.label },
  heroMeta: {
    position: 'absolute',
    left: spacing.lg,
    right: spacing.lg,
    bottom: spacing.lg,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  heroName: { ...typeScale.headline, fontSize: 19, color: colors.label, flexShrink: 1 },

  cta: { paddingHorizontal: spacing.xl, marginTop: spacing.xxl },
  newVideo: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    backgroundColor: colors.accent,
    borderRadius: radius.pill,
    minHeight: 60,
    paddingHorizontal: spacing.xl,
  },
  newVideoPressed: { opacity: 0.88, transform: [{ scale: 0.98 }] },
  newVideoLabel: { fontSize: 19, fontWeight: '600', color: colors.onAccent },

  empty: { paddingHorizontal: spacing.xl, paddingTop: spacing.xxxl, gap: spacing.md },
  emptyTitle: { ...typeScale.title2, color: colors.label },
  emptyBody: { ...typeScale.subhead, color: colors.labelSecondary, lineHeight: 21, marginBottom: spacing.lg },
});
