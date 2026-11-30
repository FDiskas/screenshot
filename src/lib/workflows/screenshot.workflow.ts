import type { JsonValue } from "@hatchet-dev/typescript-sdk";
import { CONFIG } from "../../config";
import { cacheService, SUCCESS_STATUS } from "../cache";
import { hatchet } from "../hatchet";
import { captureScreenshot } from "../screenshot";
import { createStatusFallbackBuffer } from "../screenshot-status-fallback";

interface ScreenshotInput {
  url: string;
  width: number;
  height: number;
  [key: string]: JsonValue;
}

export const ScreenshotWorkflow = hatchet.workflow<ScreenshotInput>({
  name: CONFIG.workflows.screenshot.name,
  on: {
    event: CONFIG.server.screenshotEventName,
  },
});

ScreenshotWorkflow.task({
  name: CONFIG.workflows.screenshot.taskName,
  scheduleTimeout: "1h",
  timeout: "5m",
  fn: async (input, _ctx) => {
    const { url, width, height } = input;
    const domainUrl = cacheService.getDomainUrl(url);
    console.log(
      `[Workflow] Processing screenshot for: ${domainUrl} (${width}x${height})`,
    );

    try {
      const { buffer, status } = await captureScreenshot({
        url: domainUrl,
        width,
        height,
      });
      const image =
        buffer ?? (await createStatusFallbackBuffer(width, height, status));
      const imagePath = cacheService.save(
        domainUrl,
        { width, height, status },
        image,
      );

      if (status === SUCCESS_STATUS) {
        console.log(`Successfully captured screenshot for ${domainUrl}`);
      } else {
        console.log(
          `Captured ${domainUrl} with status ${status}, saved fallback placeholder`,
        );
      }
      return { status, imagePath };
    } catch (error) {
      console.error(`Workflow error for ${domainUrl}:`, error);
      throw error; // Let Hatchet handle retries if configured
    }
  },
});
