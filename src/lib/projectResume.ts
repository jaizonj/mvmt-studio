import type { Project } from '../types';

/**
 * Quick-resume routing for tapping an existing project (Studio hero /
 * Recent rows, Projects grid). Cold launch still opens straight into
 * the camera on a fresh project — this only decides where an
 * explicitly tapped project lands:
 *
 * - No song or no takes yet → Record (there is nothing to edit).
 * - Takes exist → Editor, whether or not a cut exists yet (the
 *   editor landing auto-shuffles a first cut / single-take
 *   passthrough, and an exported project re-opens on its cut with
 *   Continue → Export one tap away, instead of a stale render state).
 *
 * Recording more takes stays one back-step from the editor, so
 * nothing is lost versus the old always-Record behaviour — the tap
 * just lands where the work actually left off.
 */
export function projectResumeRoute(project: Project): '/project/record' | '/project/editor' {
  return project.track && project.takes.length > 0 ? '/project/editor' : '/project/record';
}

/**
 * One-line stage label for resume surfaces ("Ready to export" etc.).
 * Same wording as ProjectCard's state line, kept here so the Studio
 * home rows — which don't use ProjectCard — say the same thing.
 */
export function projectStageLabel(project: Project): string {
  if (!project.track) return 'No song yet';
  if (project.takes.length === 0) return 'Ready to record';
  if (project.exportedAt && project.edl) return 'Exported';
  if (project.edl) return 'Ready to export';
  return 'Ready to edit';
}
