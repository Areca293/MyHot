import { L } from "@aihot/contracts/i18n";
import notice from "../../NOTICE?raw";
import icons from "../brand/marks/LICENSE-LobeHub?raw";
import fonts from "../../assets/og-fonts/LICENSE-NOTO-SANS?raw";

export const notices = [
  { id: "notice", title: L("项目与第三方资源声明", "Project and third-party notices"), text: notice },
  { id: "icons", title: L("图标 · LobeHub MIT 许可证", "Icons · LobeHub MIT License"), text: icons },
  { id: "fonts", title: L("字体 · SIL 开放字体许可证 1.1", "Fonts · SIL Open Font License 1.1"), text: fonts },
];
