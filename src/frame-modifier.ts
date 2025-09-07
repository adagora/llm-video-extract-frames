import { GoogleGenerativeAI } from "@google/generative-ai";
import { promises as fs } from "fs";
import { join } from "path";
import {
  parseTimeRange,
  filterFramesByTimeRange,
  getFrameNumber,
  TimeRange,
} from "./time-utils";

export interface FrameModificationOptions {
  modificationPrompt: string;
  timeRange?: TimeRange;
  fps: number;
  outputDir: string;
  sampleRate?: number; // Process every Nth frame (default: 6 for 60fps=10fps effective)
}

export interface ModificationResult {
  originalPath: string;
  modifiedPath: string;
  frameNumber: number;
  cost: number;
}

/**
 * Modify frames using Gemini AI based on time range and modification instructions
 */
export async function modifyFramesWithGemini(
  framePaths: string[],
  options: FrameModificationOptions,
  genAI: GoogleGenerativeAI,
  modelName: string = "models/gemini-2.5-flash-image-preview"
): Promise<ModificationResult[]> {
  const model = genAI.getGenerativeModel({ model: modelName });

  // Add frame numbers to paths
  const framesWithNumbers = framePaths
    .map((path) => ({
      path,
      frameNumber: getFrameNumber(path.split("/").pop() || ""),
    }))
    .filter((frame) => frame.frameNumber >= 0);

  // Filter frames by time range if specified
  const timeFilteredFrames = options.timeRange
    ? filterFramesByTimeRange(framesWithNumbers, options.timeRange, options.fps)
    : framesWithNumbers;

  // For complete coverage, process ALL frames in range (no sampling)
  const framesToModify = timeFilteredFrames;

  console.log(
    `🎨 Processing ALL ${framesToModify.length} frames in range with Gemini...`
  );

  // Debug: Show which frames are being processed
  if (framesToModify.length <= 10) {
    console.log(
      `   📋 Frames to process: ${framesToModify.map((f) => f.frameNumber).join(", ")}`
    );
  } else {
    console.log(
      `   📋 First 5 frames to process: ${framesToModify
        .slice(0, 5)
        .map((f) => f.frameNumber)
        .join(", ")}`
    );
    console.log(
      `   📋 Last 5 frames to process: ${framesToModify
        .slice(-5)
        .map((f) => f.frameNumber)
        .join(", ")}`
    );
  }
  console.log(`   Modification: "${options.modificationPrompt}"`);

  const results: ModificationResult[] = [];

  // Process frames sequentially to respect rate limits
  for (let i = 0; i < framesToModify.length; i++) {
    const frame = framesToModify[i];

    const progress = `${i + 1}/${framesToModify.length}`;
    const progressBar =
      "█".repeat(Math.floor(((i + 1) / framesToModify.length) * 20)) +
      "░".repeat(20 - Math.floor(((i + 1) / framesToModify.length) * 20));
    console.log(
      `   [${progressBar}] ${progress} | Frame ${frame.frameNumber} (modifying)`
    );

    try {
      // Read original image
      const imageBuffer = await fs.readFile(frame.path);
      const base64 = imageBuffer.toString("base64");

      // Create modification prompt
      const fullPrompt = `Modify this image: ${options.modificationPrompt}. Return only the modified image as base64, no text or explanations.`;

      // Call Gemini 2.5 Flash Image for image modification (following exact working format)
      const maxRetries = 3;
      let retryCount = 0;
      let result: any;

      while (retryCount < maxRetries) {
        try {
          // Exact format matching working example - contents array directly
          result = await model.generateContent([
            { text: fullPrompt },
            {
              inlineData: {
                data: base64,
                mimeType: "image/jpeg",
              },
            },
          ]);
          break; // Success, exit retry loop
        } catch (error: any) {
          if (error.status === 429 && retryCount < maxRetries - 1) {
            // Rate limit exceeded, wait with exponential backoff
            const waitTime = Math.pow(2, retryCount) * 2000; // 2s, 4s, 8s (longer delays)
            console.log(
              `   ⏳ Rate limit hit, waiting ${waitTime / 1000}s before retry ${retryCount + 1}/${maxRetries}...`
            );
            await new Promise((resolve) => setTimeout(resolve, waitTime));
            retryCount++;
          } else {
            throw error; // Re-throw non-rate-limit errors
          }
        }
      }

      if (!result) {
        throw new Error("Failed to generate content after all retries");
      }

      const response = await result.response;

      // Extract modified image from response
      let modifiedImageData: string | null = null;

      // Process Gemini 2.5 Flash response (matching working example format)
      try {
        for (const part of (response as any).candidates[0].content.parts) {
          if (part.text) {
            console.log(`   📝 Gemini text response: "${part.text}"`);
          } else if (part.inlineData && part.inlineData.data) {
            // Direct inlineData from Gemini 2.5
            modifiedImageData = part.inlineData.data;
            console.log(
              `   🖼️  Found inlineData image (${modifiedImageData?.length || 0} chars)`
            );
            break;
          }
        }
      } catch (parseError) {
        console.log(`   🔍 Parse error:`, parseError);
        console.log(`   🔍 Full response:`, JSON.stringify(response, null, 2));
      }

      if (!modifiedImageData) {
        console.warn(
          `   ⚠️  No modified image received for frame ${frame.frameNumber}, keeping original`
        );
        continue;
      }

      // Save modified image
      const modifiedBuffer = Buffer.from(modifiedImageData, "base64");
      const modifiedFilename = `frame_${frame.frameNumber.toString().padStart(4, "0")}_modified.jpg`;
      const modifiedPath = join(options.outputDir, modifiedFilename);

      await fs.writeFile(modifiedPath, modifiedBuffer);

      // Estimate cost (rough approximation)
      const inputTokens =
        Math.ceil(fullPrompt.length / 4) + Math.ceil(imageBuffer.length / 1000);
      const outputTokens = Math.ceil(modifiedImageData.length / 100);
      const cost = (inputTokens / 1000) * 0.075 + (outputTokens / 1000) * 0.3;

      results.push({
        originalPath: frame.path,
        modifiedPath,
        frameNumber: frame.frameNumber,
        cost,
      });

      console.log(
        `   ✅ Frame ${frame.frameNumber} modified (cost: $${cost.toFixed(4)})`
      );

      // Add delay between requests to respect rate limits (6 seconds between requests for safety)
      if (i < framesToModify.length - 1) {
        console.log(`   ⏱️  Waiting 6 seconds before next frame...`);
        await new Promise((resolve) => setTimeout(resolve, 6000));
      }
    } catch (error) {
      console.error(`   ❌ Error modifying frame ${frame.frameNumber}:`, error);
      // Continue with other frames
    }
  }

  // Success status
  const totalCost = results.reduce((sum, result) => sum + result.cost, 0);
  console.log(
    `\n💰 Total modification cost: $${totalCost.toFixed(4)} (${results.length} frames processed)`
  );

  return results;
}

/**
 * Apply modifications to all frames in a directory
 */
export async function modifyFramesInDirectory(
  inputDir: string,
  outputDir: string,
  modificationPrompt: string,
  genAI: GoogleGenerativeAI,
  timeRangeStr?: string,
  fps: number = 1,
  modelName: string = "models/gemini-2.5-flash-image-preview",
  sampleRate?: number
): Promise<ModificationResult[]> {
  // Get all frame files
  const files = await fs.readdir(inputDir);
  const framePaths = files
    .filter(
      (file) =>
        file.startsWith("frame_") &&
        file.endsWith(".jpg") &&
        !file.includes("_modified")
    )
    .sort()
    .map((file) => join(inputDir, file));

  if (framePaths.length === 0) {
    throw new Error("No frame files found in input directory");
  }

  // Parse time range if provided
  const timeRange = timeRangeStr ? parseTimeRange(timeRangeStr) : undefined;

  const options: FrameModificationOptions = {
    modificationPrompt,
    timeRange,
    fps,
    outputDir,
    sampleRate,
  };

  return await modifyFramesWithGemini(framePaths, options, genAI, modelName);
}
