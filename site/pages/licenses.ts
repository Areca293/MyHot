import { L } from "@aihot/contracts/i18n";
import { SITE } from "../site.ts";
import licenseUrl from "../../LICENSE?url&no-inline";

// Only the licenses route needs the verbatim texts in its bundle.
export { notices } from "./license-notices.ts";
export { licenseUrl };
export const maintainer = { name: "Areca293", url: "https://github.com/Areca293" };
export const downloadLabel = L("下载 MIT 许可证和完整版权声明", "Download the MIT License and copyright notices");
export const intro = L(
  `${SITE.name} 的代码采用 MIT 许可证。下文列出项目的版权声明，以及图标和字体各自的许可条款。`,
  `${SITE.name} publishes its code under the MIT License. Below are the project notices and the licenses for the icons and fonts.`,
);
export const credits = L(
  "感谢 LobeHub 提供部分图标。分享图使用 Noto Sans SC 和 Noto Sans 字体，遵循 SIL 开放字体许可证 1.1。",
  "Thanks to LobeHub for some of our icons. Link previews use Noto Sans SC and Noto Sans under the SIL Open Font License 1.1.",
);
