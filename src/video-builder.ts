import { promises as fs } from "fs";
import { join } from "path";
import { spawn, ChildProcess } from "child_process";
import ffmpegPath from "ffmpeg-static";

export interface VideoReconstructionOptions {
  inputDir: string;
  outputPath: string;
  fps: number;
  originalVideoPath?: string; // For copying audio and metadata
  videoCodec?: string;
  videoQuality?: string;
}

/**
 * Reconstruct video from modified frames using FFmpeg
 */
export async function reconstructVideoFromFrames(
  options: VideoReconstructionOptions
): Promise<void> {
  const {
    inputDir,
    outputPath,
    fps,
    originalVideoPath,
    videoCodec = "libx264",
    videoQuality = "23",
  } = options;

  console.log("🎥 Reconstructing video from frames...");
  console.log(`   Input directory: ${inputDir}`);
  console.log(`   Output: ${outputPath}`);
  console.log(`   FPS: ${fps}`);

  // Find all frame files (both original and modified)
  const files = await fs.readdir(inputDir);
  const frameFiles = files
    .filter(
      (file) =>
        file.startsWith("frame_") &&
        file.endsWith(".jpg") &&
        !file.includes("_modified")
    )
    .sort();

  if (frameFiles.length === 0) {
    throw new Error("No frame files found in input directory");
  }

  console.log(`   Found ${frameFiles.length} total frames in directory`);

  // Replace original frames with modified versions when available
  let replacedCount = 0;
  console.log(`   🔄 Replacing original frames with modified versions...`);

  for (let i = 0; i < frameFiles.length; i++) {
    const baseFrame = frameFiles[i];
    const modifiedFrame = `${baseFrame.replace(".jpg", "")}_modified.jpg`;
    const basePath = join(inputDir, baseFrame);
    const modifiedPath = join(inputDir, modifiedFrame);

    // Check if modified version exists
    try {
      await fs.access(modifiedPath);
      // Replace original with modified version
      await fs.copyFile(modifiedPath, basePath);
      await fs.unlink(modifiedPath); // Clean up the _modified file
      replacedCount++;
      console.log(`   🔄 Replaced: ${baseFrame} ← ${modifiedFrame} ✅`);
    } catch {
      console.log(`   📄 Original kept: ${baseFrame}`);
    }
  }

  console.log(
    `   🧹 Clean up: ${replacedCount} frames replaced, zero duplicates maintained`
  );

  // Create FFmpeg arguments using original frame names (now containing modified data)
  const ffmpegArgs = [
    "-y", // Overwrite output files
    "-framerate",
    fps.toString(),
    "-i",
    join(inputDir, "frame_%04d.jpg"), // Clean input pattern
  ];

  // If we have an original video, try to copy audio and other streams
  if (originalVideoPath) {
    console.log(`   Copying audio from: ${originalVideoPath}`);
    ffmpegArgs.push(
      "-i",
      originalVideoPath, // Original video for audio
      "-c:v",
      videoCodec, // Video codec
      "-crf",
      videoQuality, // Video quality
      "-c:a",
      "copy", // Copy audio stream
      "-map",
      "0:v:0", // Map video from frames
      "-map",
      "1:a:0?" // Map audio from original video (optional)
    );
  } else {
    // No original video, just create video from frames
    ffmpegArgs.push(
      "-c:v",
      videoCodec,
      "-crf",
      videoQuality,
      "-pix_fmt",
      "yuv420p"
    );
  }

  ffmpegArgs.push(outputPath); // Output file

  console.log(`   FFmpeg command: ffmpeg ${ffmpegArgs.join(" ")}`);

  return new Promise((resolve, reject) => {
    if (!ffmpegPath) {
      reject(new Error("FFmpeg not found"));
      return;
    }

    const ffmpeg = spawn(ffmpegPath, ffmpegArgs, {
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stderr = "";
    let stdout = "";

    ffmpeg.stdout.on("data", (data: Buffer) => {
      stdout += data.toString();
    });

    ffmpeg.stderr.on("data", (data: Buffer) => {
      stderr += data.toString();
    });

    ffmpeg.on("close", (code: number | null) => {
      if (code === 0) {
        console.log("✅ Video reconstruction completed successfully");
        console.log(`   Output saved to: ${outputPath}`);

        // Log file size
        fs.stat(outputPath)
          .then((stats) => {
            console.log(
              `   File size: ${(stats.size / 1024 / 1024).toFixed(2)} MB`
            );
          })
          .catch(() => {}); // Ignore stat errors

        resolve();
      } else {
        console.error("❌ FFmpeg process failed");
        console.error("FFmpeg stderr:", stderr);
        reject(new Error(`FFmpeg exited with code ${code}: ${stderr}`));
      }
    });

    ffmpeg.on("error", (error: Error) => {
      console.error("❌ FFmpeg spawn error:", error);
      reject(error);
    });
  });
}

/**
 * Create video from frames with automatic settings detection
 */
export async function createVideoFromFrames(
  inputDir: string,
  outputPath: string,
  fps: number = 1,
  originalVideoPath?: string
): Promise<void> {
  const options: VideoReconstructionOptions = {
    inputDir,
    outputPath,
    fps,
    originalVideoPath,
    videoCodec: "libx264",
    videoQuality: "23",
  };

  await reconstructVideoFromFrames(options);
}

/**
 * Get video info using FFmpeg (for debugging)
 */
export async function getVideoInfo(videoPath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!ffmpegPath) {
      reject(new Error("FFmpeg not found"));
      return;
    }

    const ffmpeg = spawn(ffmpegPath, ["-i", videoPath], {
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stderr = "";

    ffmpeg.stderr.on("data", (data: Buffer) => {
      stderr += data.toString();
    });

    ffmpeg.on("close", () => {
      resolve(stderr);
    });

    ffmpeg.on("error", (error: Error) => reject(error));
  });
}

/**
 * Detect video frame rate from source video
 */
export async function detectVideoFrameRate(videoPath: string): Promise<number> {
  try {
    const info = await getVideoInfo(videoPath);

    // Look for frame rate in the format: "59.94 fps" or "30 fps"
    const fpsMatch = info.match(/(\d+(?:\.\d+)?)\s*fps/);
    if (fpsMatch) {
      const fps = parseFloat(fpsMatch[1]);
      console.log(`   Detected original frame rate: ${fps} fps`);
      return fps;
    }

    // Fallback: look for tbr (time base rate)
    const tbrMatch = info.match(/(\d+(?:\.\d+)?)\s*tbr/);
    if (tbrMatch) {
      const fps = parseFloat(tbrMatch[1]);
      console.log(`   Detected time base rate: ${fps} fps`);
      return fps;
    }

    console.log(`   Could not detect frame rate, using default: 30 fps`);
    return 30; // Default fallback
  } catch (error) {
    console.log(`   Error detecting frame rate, using default: 30 fps`);
    return 30; // Default fallback
  }
}
