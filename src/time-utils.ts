/**
 * Time range utilities for video frame processing
 */

export interface TimeRange {
  startSeconds: number;
  endSeconds: number;
}

export interface FrameRange {
  startFrame: number;
  endFrame: number;
}

/**
 * Parse time range string into seconds
 * Supports formats: "10-20", "00:10-00:20", "1:30-2:45"
 */
export function parseTimeRange(rangeStr: string): TimeRange {
  const parts = rangeStr.split("-");
  if (parts.length !== 2) {
    throw new Error(
      'Invalid time range format. Use: "start-end" (e.g., "10-20" or "00:10-00:20")'
    );
  }

  const startSeconds = parseTimeString(parts[0].trim());
  const endSeconds = parseTimeString(parts[1].trim());

  if (startSeconds >= endSeconds) {
    throw new Error("Start time must be less than end time");
  }

  return { startSeconds, endSeconds };
}

/**
 * Parse time string into seconds
 * Supports: "10", "00:10", "1:30"
 */
function parseTimeString(timeStr: string): number {
  const parts = timeStr.split(":").map(Number);

  if (parts.length === 1) {
    return parts[0];
  } else if (parts.length === 2) {
    return parts[0] * 60 + parts[1];
  } else if (parts.length === 3) {
    return parts[0] * 3600 + parts[1] * 60 + parts[2];
  } else {
    throw new Error(
      'Invalid time format. Use: "seconds", "MM:SS", or "HH:MM:SS"'
    );
  }
}

/**
 * Convert time range to frame range based on FPS
 */
export function timeRangeToFrameRange(
  timeRange: TimeRange,
  fps: number
): FrameRange {
  const startFrame = Math.floor(timeRange.startSeconds * fps);
  const endFrame = Math.floor(timeRange.endSeconds * fps);

  return {
    startFrame: Math.max(0, startFrame),
    endFrame: Math.max(startFrame + 1, endFrame),
  };
}

/**
 * Filter frames based on time range
 */
export function filterFramesByTimeRange(
  frames: { path: string; frameNumber: number }[],
  timeRange: TimeRange,
  fps: number
): { path: string; frameNumber: number }[] {
  const frameRange = timeRangeToFrameRange(timeRange, fps);

  console.log(
    `   ⏰ Time range: ${timeRange.startSeconds}-${timeRange.endSeconds}s`
  );
  console.log(
    `   🎞️  FPS: ${fps}, Frame range: ${frameRange.startFrame}-${frameRange.endFrame}`
  );
  console.log(
    `   📊 Available frames: ${frames.length} total (first: ${frames[0]?.frameNumber}, last: ${frames[frames.length - 1]?.frameNumber})`
  );

  const filteredFrames = frames.filter(
    (frame) =>
      frame.frameNumber >= frameRange.startFrame &&
      frame.frameNumber <= frameRange.endFrame
  );

  console.log(
    `   ✅ Filtered frames: ${filteredFrames.length} match time range`
  );

  return filteredFrames;
}

/**
 * Get frame number from filename (e.g., frame_0001.jpg -> 1)
 */
export function getFrameNumber(filename: string): number {
  const match = filename.match(/frame_(\d{4})\.jpg$/);
  return match ? parseInt(match[1]) : -1;
}

/**
 * Parse multiple time ranges separated by commas
 * Supports formats: "10-20", "00:10-00:20,1:30-2:45"
 */
export function parseMultipleTimeRanges(rangeStr: string): TimeRange[] {
  if (!rangeStr || rangeStr.trim() === "") {
    return [];
  }

  const rangeStrings = rangeStr
    .split(",")
    .map((str) => str.trim())
    .filter((str) => str.length > 0);
  const timeRanges: TimeRange[] = [];

  for (const rangeString of rangeStrings) {
    try {
      const timeRange = parseTimeRange(rangeString);
      timeRanges.push(timeRange);
    } catch (error) {
      throw new Error(
        `Invalid time range "${rangeString}": ${(error as Error).message}`
      );
    }
  }

  // Optional: validate that ranges don't overlap
  validateRangeOverlaps(timeRanges);

  return timeRanges;
}

/**
 * Validate that time ranges don't overlap and are in chronological order
 */
function validateRangeOverlaps(timeRanges: TimeRange[]): void {
  // Sort ranges by start time
  const sortedRanges = [...timeRanges].sort(
    (a, b) => a.startSeconds - b.startSeconds
  );

  for (let i = 1; i < sortedRanges.length; i++) {
    const prevRange = sortedRanges[i - 1];
    const currentRange = sortedRanges[i];

    if (currentRange.startSeconds < prevRange.endSeconds) {
      throw new Error(
        `Time ranges overlap or are not in chronological order: ` +
          `${prevRange.startSeconds}-${prevRange.endSeconds}s conflicts with ` +
          `${currentRange.startSeconds}-${currentRange.endSeconds}s`
      );
    }
  }
}
