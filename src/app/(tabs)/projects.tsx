import Ionicons from '@expo/vector-icons/Ionicons';
import { Image } from 'expo-image';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { EmptyState } from '../../components/ui/EmptyState';
import { AnimatedPressable, CALM_SPRING } from '../../components/ui/motion';
import { hapticImpact, hapticSelection, hapticWarning } from '../../lib/haptics';
import { projectResumeRoute, projectStageLabel } from '../../lib/projectResume';
import { getCachedThumbnail, loadThumbnails } from '../../lib/thumbnails';
import { useStudio } from '../../store/StudioContext';
import { colors, formatTime, radius, spacing, type as typeScale } from '../../theme';
import type { Project } from '../../types';

/**
 * Projects — dark redesign (mvmt-redesign-dark-v2/02-projects).
 * Black, large title, 2-column portrait thumbnail grid: media,
 * name, date, duration pill. The active project carries the teal
 * selection outline. Rename/delete live on long-press.
 */
export default function ProjectsScreen() {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const studio = useStudio();
  const { projects, activeProjectId, hydrated } = studio;
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const visibleProjects = query.trim()
    ? projects.filter((project) => project.name.toLowerCase().includes(query.trim().toLowerCase()))
    : projects;

  const open = (project: Project) => {
    hapticSelection();
    studio.openProject(project.id);
    // Quick resume: land where the work left off (Editor once takes
    // exist, Record before that) instead of always the camera.
    router.push(projectResumeRoute(project));
  };

  const startNewProject = () => {
    const active = projects.find((p) => p.id === activeProjectId);
    const untouched = active && active.takes.length === 0 && active.track === null;
    if (!untouched) studio.createProject();
    router.push('/project/record');
  };

  const rename = (project: Project) => {
    hapticSelection();
    Alert.prompt('Rename project', undefined, (name) => studio.renameProject(project.id, name ?? ''), 'plain-text', project.name);
  };

  const remove = (project: Project) => {
    // Destructive confirm: warn as the Alert shows, thud on confirm
    // (map §3.9).
    hapticWarning();
    Alert.alert('Delete project?', `"${project.name}" and its edit will be removed. Recorded take files stay in the app sandbox but will no longer be listed.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          hapticImpact('medium');
          studio.deleteProject(project.id);
        },
      },
    ]);
  };

  // Long-press was rename-only; it now offers rename + delete, since
  // the grid cards carry no visible action buttons (redesign ref).
  const showActions = (project: Project) => {
    // Long-press recognition = thud (map §3.1).
    hapticImpact('medium');
    Alert.alert(project.name, undefined, [
      { text: 'Rename', onPress: () => rename(project) },
      { text: 'Delete', style: 'destructive', onPress: () => remove(project) },
      { text: 'Cancel', style: 'cancel' },
    ]);
  };

  const gutter = spacing.lg;
  const cellWidth = (width - spacing.xl * 2 - gutter) / 2;

  return (
    <ScrollView
      style={styles.root}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      automaticallyAdjustKeyboardInsets
      contentContainerStyle={{ paddingTop: insets.top + spacing.xl, paddingBottom: spacing.xxxl }}>
      <View style={styles.header}>
        <Text style={styles.largeTitle}>Projects</Text>
        <Pressable
          style={styles.searchButton}
          hitSlop={8}
          onPress={() => {
            hapticSelection();
            setSearchOpen((open) => !open);
            if (searchOpen) setQuery('');
          }}
          accessibilityRole="button"
          accessibilityLabel={searchOpen ? 'Close project search' : 'Search projects'}
          accessibilityState={{ expanded: searchOpen }}>
          <Ionicons name={searchOpen ? 'close' : 'search-outline'} size={26} color={colors.label} />
        </Pressable>
      </View>
      {searchOpen ? (
        <View style={styles.searchWrap}>
          <Ionicons name="search" size={17} color={colors.labelSecondary} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search projects"
            placeholderTextColor={colors.labelSecondary}
            autoFocus
            autoCorrect={false}
            returnKeyType="search"
            clearButtonMode="while-editing"
            style={styles.searchInput}
            accessibilityLabel="Search projects by name"
          />
        </View>
      ) : null}

      {!hydrated ? null : projects.length === 0 ? (
        <View style={styles.emptyWrap}>
          <EmptyState
            icon="folder-open-outline"
            title="No projects yet"
            body="Projects you create will live here."
            actionLabel="New Project"
            actionIcon="add"
            onAction={startNewProject}
          />
        </View>
      ) : (
        visibleProjects.length === 0 ? (
          <Text style={styles.noResults}>No projects match “{query.trim()}”.</Text>
        ) : (
        <View style={[styles.grid, { columnGap: gutter, rowGap: spacing.xl }]}>
          {visibleProjects.map((project) => (
            <ProjectCell
              key={project.id}
              project={project}
              width={cellWidth}
              // A lone project is not a "selection" — the teal outline
              // only reads as selected among other projects (QA P1).
              isActive={projects.length > 1 && project.id === activeProjectId}
              onPress={() => open(project)}
              onLongPress={() => showActions(project)}
            />
          ))}
          {!query.trim() ? (
            <Pressable
              style={{ width: cellWidth }}
              onPress={startNewProject}
              accessibilityRole="button"
              accessibilityLabel="New project">
              <View style={[styles.thumb, styles.newProjectCell]}>
                <Ionicons name="add" size={32} color={colors.accent} />
              </View>
              <Text style={styles.name}>New Project</Text>
              <Text style={styles.date}>Start a video</Text>
            </Pressable>
          ) : null}
        </View>
        )
      )}
    </ScrollView>
  );
}

/** One grid cell: portrait media, duration pill, name + date below. */
function ProjectCell({
  project,
  width,
  isActive,
  onPress,
  onLongPress,
}: {
  project: Project;
  width: number;
  isActive: boolean;
  onPress: () => void;
  onLongPress: () => void;
}) {
  const thumbUri = project.takes[0]?.uri;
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

  const thumb = thumbUri ? getCachedThumbnail(thumbUri, 0) : null;
  const duration = project.trackRegion.durationSeconds ?? project.track?.durationSeconds ?? null;
  const date = new Date(project.updatedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

  // Motion-3 press expand: the thumbnail image zooms gently inside
  // its clipped frame while pressed (calm spring, no overshoot) and
  // settles back on release — navigation timing is untouched.
  // Reduce Motion: no zoom, opacity feedback only.
  const reducedMotion = useReducedMotion();
  const pressProgress = useSharedValue(0);
  const cellStyle = useAnimatedStyle(() => ({
    opacity: 1 - 0.15 * pressProgress.value,
  }));
  const thumbZoomStyle = useAnimatedStyle(() => ({
    transform: [{ scale: reducedMotion ? 1 : 1 + 0.045 * pressProgress.value }],
  }));
  const setPressed = (pressed: boolean) => {
    pressProgress.value = reducedMotion
      ? pressed
        ? 1
        : 0
      : withSpring(pressed ? 1 : 0, CALM_SPRING);
  };

  return (
    <AnimatedPressable
      onPress={onPress}
      onLongPress={onLongPress}
      onPressIn={() => setPressed(true)}
      onPressOut={() => setPressed(false)}
      accessibilityRole="button"
      accessibilityLabel={`${project.name}. ${projectStageLabel(project)}${isActive ? '. Current project' : ''}`}
      style={[{ width }, cellStyle]}>
      <View style={[styles.thumbWrap, isActive && styles.thumbActive]}>
        <Animated.View style={thumbZoomStyle}>
          {thumb ? (
            <Image source={thumb} style={styles.thumb} contentFit="cover" transition={150} />
          ) : (
            <View style={[styles.thumb, styles.thumbPlaceholder]}>
              <Ionicons name="musical-notes" size={28} color={colors.labelSecondary} />
              <Text style={styles.placeholderLabel}>{projectStageLabel(project)}</Text>
            </View>
          )}
        </Animated.View>
        <View style={styles.durationPill}>
          <Text style={styles.durationText}>
            {duration !== null ? formatTime(duration) : projectStageLabel(project)}
          </Text>
        </View>
      </View>
      <Text style={styles.name} numberOfLines={1}>
        {project.name}
      </Text>
      <Text style={styles.date}>{date} · {projectStageLabel(project)}</Text>
    </AnimatedPressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.base },
  header: {
    paddingHorizontal: spacing.xl,
    marginBottom: spacing.xxl,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  searchButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginHorizontal: spacing.xl,
    marginTop: -spacing.md,
    marginBottom: spacing.xl,
    paddingHorizontal: spacing.md,
    minHeight: 44,
    borderRadius: radius.md,
    backgroundColor: colors.card,
  },
  searchInput: { flex: 1, color: colors.label, fontSize: 16, paddingVertical: spacing.sm },
  noResults: { ...typeScale.body, color: colors.labelSecondary, paddingHorizontal: spacing.xl },
  placeholderLabel: { ...typeScale.footnote, color: colors.labelSecondary, marginTop: spacing.sm },
  newProjectCell: {
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.lg,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: colors.materialBorder,
    backgroundColor: colors.card,
  },
  largeTitle: { ...typeScale.largeTitle, color: colors.label },
  grid: { flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: spacing.xl },
  emptyWrap: { paddingHorizontal: spacing.xl },

  thumbWrap: { borderRadius: radius.lg, overflow: 'hidden', backgroundColor: colors.card },
  // Teal = selection only: the current project gets the outline.
  thumbActive: { borderWidth: 2, borderColor: colors.accent },
  thumb: { width: '100%', aspectRatio: 0.72 },
  thumbPlaceholder: { alignItems: 'center', justifyContent: 'center', backgroundColor: colors.elevated, paddingHorizontal: spacing.md },
  durationPill: {
    position: 'absolute',
    right: spacing.sm,
    bottom: spacing.sm,
    backgroundColor: colors.material,
    borderRadius: radius.sm,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  durationText: { fontSize: 12, fontWeight: '600', color: colors.label },
  name: { ...typeScale.subhead, fontWeight: '600', color: colors.label, marginTop: spacing.sm },
  date: { ...typeScale.footnote, color: colors.labelTertiary, marginTop: 2 },
});
