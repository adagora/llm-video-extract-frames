import { Command } from "commander";
import { analyzeVideoWithFrames } from "./index";
import { extractFrames } from "./llm_video-frames";
import { modifyFramesInDirectory } from "./frame-modifier";
import { createVideoFromFrames, detectVideoFrameRate } from "./video-builder";
import {
  parseTimeRange,
  parseMultipleTimeRanges,
  TimeRange,
} from "./time-utils";
import { GoogleGenerativeAI } from "@google/generative-ai";
import { config } from "dotenv";
import { promises as fs } from "fs";
import { join } from "path";
import crypto from "crypto";

config();

// Initialize Gemini AI
const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY || "");

// Cache and report utilities
async function getVideoHash(videoPath: string): Promise<string> {
  const actualPath = videoPath.replace("video:", "").split("?")[0];
  const stats = await fs.stat(actualPath);
  const hash = crypto.createHash("md5");
  hash.update(`${actualPath}:${stats.mtime.getTime()}:${stats.size}`);
  return hash.digest("hex");
}

async function isVideoProcessed(
  videoPath: string,
  cacheDir: string = ".video_cache"
): Promise<boolean> {
  try {
    await fs.access(cacheDir);
    const hash = await getVideoHash(videoPath);
    await fs.access(join(cacheDir, `${hash}.processed`));
    return true;
  } catch {
    return false;
  }
}

async function markVideoProcessed(
  videoPath: string,
  cacheDir: string = ".video_cache"
): Promise<void> {
  await fs.mkdir(cacheDir, { recursive: true });
  const hash = await getVideoHash(videoPath);
  await fs.writeFile(
    join(cacheDir, `${hash}.processed`),
    new Date().toISOString()
  );
}

async function saveReport(
  videoPath: string,
  analysis: string,
  outputDir?: string
): Promise<string> {
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const actualPath = videoPath.replace("video:", "").split("?")[0];
  const videoName =
    actualPath
      .split("/")
      .pop()
      ?.replace(/\.[^/.]+$/, "") || "video";
  const reportDir = outputDir || ".";
  const reportPath = join(reportDir, `${videoName}_analysis_${timestamp}.txt`);

  await fs.mkdir(reportDir, { recursive: true });
  await fs.writeFile(reportPath, analysis);
  return reportPath;
}

// efekty presets
const EFFECT_PRESETS = {
  "blur-faces": "Blur all faces in the image to preserve privacy",
  cartoon:
    "Convert the image to a cartoon style with bright colors and exaggerated features",
  "enhance-colors":
    "Enhance colors and brightness to make the image more vibrant and appealing",
  "add-shadow": "Add dramatic shadow effects to create depth and mood",
  sepia: "Apply sepia tone filter for a vintage look",
  "black-white": "Convert to classic black and white",
  "boost-contrast": "Increase contrast and sharpen details",
};

// Function to generate prompt from preset
function getPresetPrompt(preset: string, intensity: number = 1.0): string {
  const basePrompt =
    EFFECT_PRESETS[preset as keyof typeof EFFECT_PRESETS] || preset;

  if (intensity !== 1.0) {
    return `${basePrompt}. Apply with intensity ${(intensity * 100).toFixed(0)}% and maintain natural appearance.`;
  }

  return basePrompt;
}

const program = new Command();

program
  .name("video-frames")
  .description(
    "Enhanced video editing with AI effects, range selection, and reconstruction"
  )
  .version("2.0.0");

// Extract command
program
  .command("extract <video-path>")
  .description("Extract frames from video file")
  .option("-o, --output <directory>", "Output directory for frames")
  .option("-f, --fps <fps>", "Frame rate for extraction", parseFloat)
  .option("--with-timestamps", "Add timestamp overlay to frames")
  .option("--dry-run", "Show what would be extracted without processing")
  .action(async (videoPath: string, options: any) => {
    try {
      if (!videoPath.startsWith("video:")) {
        videoPath = `video:${videoPath}`;
      }

      if (options.fps) {
        videoPath += videoPath.includes("?")
          ? `&fps=${options.fps}`
          : `?fps=${options.fps}`;
      }

      if (options.withTimestamps) {
        videoPath += videoPath.includes("?")
          ? `&timestamps=1`
          : `?timestamps=1`;
      }

      if (options.dryRun) {
        const originalFps = await detectVideoFrameRate(
          videoPath.replace("video:", "").split("?")[0]
        );
        console.log("🧪 Dry run mode:");
        console.log(`   Video: ${videoPath}`);
        console.log(`   FPS: ${options.fps || originalFps}`);
        console.log(`   Output: ${options.output || "temp directory"}`);
        return;
      }

      console.log(`🎬 Extracting frames from ${videoPath}...`);
      const frames = await extractFrames(videoPath, options.output);
      console.log(
        `✅ Extracted ${frames.length} frames to ${options.output || "temp directory"}`
      );
    } catch (error) {
      console.error("❌ Error:", error);
      process.exit(1);
    }
  });

// Modify command
program
  .command("modify <video-path>")
  .description("Modify video with AI effects on specific time ranges")
  .argument("<prompt>", "Modification prompt or effect preset")
  .option(
    "-t, --time-range <ranges>",
    'Time range(s) as comma-separated values (e.g.: "10-20")'
  )
  .option("-p, --preset <preset>", "Use preset effect from available options")
  .option(
    "-i, --intensity <intensity>",
    "Effect intensity (0.0-1.0)",
    parseFloat,
    1.0
  )
  .option("-o, --output <directory>", "Output directory for results")
  .option(
    "-m, --model <model>",
    "Gemini model",
    "models/gemini-2.5-flash-image-preview"
  )
  .option("-r, --reconstruct", "Reconstruct video after modification")
  .option("--dry-run", "Show what would be modified without processing")
  .option("--with-cost-estimate", "Show cost estimation before processing")
  .option("--full-video", "Modify entire video without time range restrictions")
  .option(
    "--sample-rate <rate>",
    "Process every Nth frame for cost optimization",
    parseInt
  )
  .action(async (videoPath: string, prompt: string, options: any) => {
    try {
      if (!videoPath.startsWith("video:")) {
        videoPath = `video:${videoPath}`;
      }

      let finalPrompt = prompt;

      // Handle preset effects
      if (options.preset) {
        if (!EFFECT_PRESETS[options.preset as keyof typeof EFFECT_PRESETS]) {
          console.error(`❌ Unknown preset "${options.preset}"`);
          console.log(
            `   Available presets: ${Object.keys(EFFECT_PRESETS).join(", ")}`
          );
          process.exit(1);
        }
        finalPrompt = getPresetPrompt(options.preset, options.intensity);
        console.log(
          `🎨 Using preset "${options.preset}" with prompt: "${finalPrompt}"`
        );
      }

      // Handle full video mode vs time range mode
      let timeRanges: TimeRange[] = [];
      let processingMode = "range-based";
      let rangeDescription = "all frames";

      if (options.fullVideo) {
        processingMode = "full video";
        rangeDescription = "entire video";
        console.log("🎥 Processing entire video (no time range restrictions)");
      } else if (options.timeRange) {
        timeRanges = parseMultipleTimeRanges(options.timeRange);
        rangeDescription = timeRanges
          .map((r: TimeRange) => `${r.startSeconds}-${r.endSeconds}s`)
          .join(", ");
        console.log(`⏰ Processing ranges: ${rangeDescription}`);
      } else {
        console.log("🎥 Processing all frames (no time range specified)");
      }

      if (options.dryRun) {
        console.log("🧪 Dry run mode:");
        console.log(`   Video: ${videoPath}`);
        console.log(`   Prompt: "${finalPrompt}"`);
        console.log(`   Mode: ${processingMode}`);
        console.log(`   Processing: ${rangeDescription}`);
        if (options.reconstruct) {
          console.log(`   Output: ${options.output}/modified_video.mp4`);
        }
        return;
      }

      // Detect video FPS and preserve 1:1 frame rate
      const originalVideoPath = videoPath.replace("video:", "").split("?")[0];
      const originalFps = await detectVideoFrameRate(originalVideoPath);
      console.log(
        `   Original FPS detected: ${originalFps} (preserving 1:1 smoothness)`
      );

      // Extract frames at original FPS for perfect reconstruction
      console.log(`🎬 Extracting frames at ${originalFps} fps...`);
      const videoPathWithFps = videoPath.includes("?")
        ? `${videoPath}&fps=${originalFps}`
        : `video:${originalVideoPath}?fps=${originalFps}`;
      const frames = await extractFrames(videoPathWithFps, options.output);
      const outputDir =
        frames[0]?.path.split("/").slice(0, -1).join("/") || "temp";

      // Apply modifications
      console.log("🎨 Modifying frames with Gemini...");
      // Pass sample rate for API optimization
      const modificationResults = await modifyFramesInDirectory(
        outputDir,
        outputDir,
        finalPrompt,
        genAI,
        timeRanges.length > 0
          ? timeRanges
              .map((r: TimeRange) => `${r.startSeconds}-${r.endSeconds}`)
              .join(",")
          : undefined,
        originalFps,
        options.model,
        options.sampleRate
      );

      // Show cost if requested
      if (options.withCostEstimate) {
        const totalCost = modificationResults.reduce(
          (sum, result) => sum + result.cost,
          0
        );
        console.log(
          `\n💰 Total cost: $${totalCost.toFixed(4)} for ${modificationResults.length} frames`
        );
      }

      console.log(`\n✅ Modified ${modificationResults.length} frames`);

      // Reconstruct if requested
      if (options.reconstruct) {
        const outputVideoPath = join(outputDir, "modified_video.mp4");
        console.log(`🎥 Creating modified video...`);
        await createVideoFromFrames(
          outputDir,
          outputVideoPath,
          originalFps,
          videoPath.replace("video:", "").split("?")[0]
        );
        console.log(`✅ Modified video saved to: ${outputVideoPath}`);
      }
    } catch (error) {
      console.error("❌ Error:", error);
      process.exit(1);
    }
  });

// Analyze command
program
  .command("analyze <video-path>")
  .description("Analyze video content with AI")
  .argument("<prompt>", "Analysis prompt")
  .option(
    "-o, --output <directory>",
    "Output directory for results and reports"
  )
  .option(
    "-m, --model <model>",
    "Gemini model",
    "models/gemini-2.5-flash-image-preview"
  )
  .option("-s, --save-report", "Save analysis report to file")
  .option("--cache", "Use caching (default)")
  .option("--no-cache", "Skip cache check")
  .action(async (videoPath: string, prompt: string, options: any) => {
    try {
      if (!videoPath.startsWith("video:")) {
        videoPath = `video:${videoPath}`;
      }

      console.log("🎬 Starting video analysis with Gemini...");
      const analysis = await analyzeVideoWithFrames(
        videoPath,
        prompt,
        options.output,
        options.model
      );

      // Caching
      if (options.cache !== false) {
        await markVideoProcessed(videoPath);
      }

      // Save report
      if (options.saveReport) {
        const reportPath = await saveReport(
          videoPath,
          analysis,
          options.output
        );
        console.log(`💾 Report saved to: ${reportPath}`);
      }

      console.log("\n📝 Analysis Result:");
      console.log(analysis);
    } catch (error) {
      console.error("❌ Error:", error);
      process.exit(1);
    }
  });

// Reconstruct command
program
  .command("reconstruct <frames-dir>")
  .description("Reconstruct video from frame directory")
  .option("-o, --output <video-path>", "Output video file path")
  .option("-f, --fps <fps>", "Frame rate for reconstruction", parseFloat)
  .option("-a, --audio <audio-source>", "Audio source video path")
  .option("--codec <codec>", "Video codec", "libx264")
  .option(
    "--quality <quality>",
    "Quality setting (0-51 for H.264)",
    parseInt,
    23
  )
  .action(async (framesDir: string, options: any) => {
    try {
      const fps = options.fps || (await detectVideoFrameRate(options.audio));
      const outputPath = options.output || join(framesDir, "reconstructed.mp4");

      console.log(`🎥 Reconstructing video from ${framesDir}...`);
      await createVideoFromFrames(framesDir, outputPath, fps, options.audio);
      console.log(`✅ Video saved to: ${outputPath}`);
    } catch (error) {
      console.error("❌ Error:", error);
      process.exit(1);
    }
  });

// Quick test command for single frame processing
program
  .command("quick-test")
  .description("Quick test: extract 1 frame, LLM edit, make video")
  .option("-f, --fps <fps>", "Output video FPS", parseFloat, 5)
  .action(async (options: any) => {
    try {
      const videoPath = "tests/Mieszkanie.mp4";
      const randomEdits = [
        "add cartoon-style explosions everywhere",
        "turn everything into vivid neon colors",
        "make it look like an old Hollywood movie with dramatic lighting",
        "add glowing magical fairy dust everywhere",
        "transform into a psychedelic art piece",
      ];

      const randomEdit =
        randomEdits[Math.floor(Math.random() * randomEdits.length)];

      console.log("🎯 Quick Test: 1 Frame → LLM Edit → Video");
      console.log("─────────────────────────────────────");
      console.log(`   Video: ${videoPath}`);
      console.log(`   Random Edit: "${randomEdit}"`);
      console.log(`   Output FPS: ${options.fps}`);
      console.log("");

      // Run the full pipeline
      const command = `node dist/cli.js modify ${videoPath} "${randomEdit}" --time-range "0-0.1" --model "models/gemini-1.5-flash" --reconstruct --with-cost-estimate`;

      console.log(`🚀 Executing: ${command}`);
      console.log("");

      const { exec } = await import("child_process");
      exec(
        command,
        { cwd: "/Users/gora/AI_Project/frames_video" },
        (error, stdout, stderr) => {
          if (stdout) console.log(stdout);
          if (stderr) console.error(stderr);
          if (error) console.error("Execution error:", error);
        }
      );
    } catch (error) {
      console.error("❌ Test failed:", error);
      process.exit(1);
    }
  });

program.parse();
