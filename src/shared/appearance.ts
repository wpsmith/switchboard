import type { Settings } from './types';

export type Tokens = Record<string, string>;

export interface Palette {
  id: string;
  name: string;
  character: string;
  light: Tokens;
  dark: Tokens;
}

export const PALETTES: readonly Palette[] = [
  { id: "switchboard", name: "Switchboard", character: "The default: cool grey with the patch-cable teal.",
    light: {"page":"#DCE1E6","ink":"#1D2228","ink-2":"#5B6470","ink-3":"#646C76","win":"#FFFFFF","side":"#EEEFF2","line":"#E3E5E8","teal":"#0E7C74","teal-soft":"#E6F7F5","on-teal":"#FFFFFF","on-ink":"#FFFFFF","wait":"#996102","wait-soft":"#FFF3D4","wait-line":"#F1DDA6","late":"#AB2C39","late-soft":"#FFE7DA","late-line":"#F6C9C2","brand":"#009999","mark-jack":"#E9ECEF","mark-wait":"#C48509","focus":"#7CC4BD","divider":"#C9CED4","light-red":"#FF5F57","light-yellow":"#FEBC2E","light-green":"#28C840","edge":"rgba(0,0,0,.2)","shadow":"rgba(20,30,45,.45)","shadow-soft":"rgba(20,30,45,.4)","backdrop":"rgba(20,30,45,.25)","track":"rgba(0,0,0,.12)","hover":"rgba(0,0,0,.035)","hover-2":"rgba(0,0,0,.04)","tint":"rgba(0,0,0,.05)","tint-2":"rgba(0,0,0,.06)","idle":"#B6BCC4","off-ring":"#A3AAB3","dash":"#B9C0C8","folder":"#6E93C2","field":"#FFFFFF","field-line":"#D5D8DD","field-off":"#F5F6F7","chip-line":"rgba(0,0,0,.14)","send-off":"#A9B0B8","todo-bg":"#E6E8EE","bar-2":"#FAFAFB","card":"#FCFCFD","fill":"#EEF0F2","fill-2":"#D9DDE2","fill-3":"#E6E8EB","rv-page":"#F4F5F7","conn":"#E9ECEF","col":"#F3F4F6","col-now":"#E9F3F2","failed-bg":"#FFF8F4","code-bg":"#1D2228","code-ink":"#E6E8EB","panel":"rgba(250,250,251,.97)","scrim":"rgba(29,34,40,.72)","on-scrim":"#FFFFFF"},
    dark: {"page":"#0D1014","ink":"#E4E7EB","ink-2":"#A3ACB7","ink-3":"#959EA9","win":"#181B20","side":"#1F2329","line":"#2E333B","teal":"#3DBDB0","teal-soft":"#16302E","on-teal":"#0A1A18","on-ink":"#181B20","wait":"#F2B84B","wait-soft":"#33270D","wait-line":"#574215","late":"#FF8F66","late-soft":"#3A1E12","late-line":"#66331C","brand":"#009999","mark-jack":"#0A0D10","mark-wait":"#F2B84B","focus":"#5CC2B8","divider":"#3A4048","light-red":"#FF5F57","light-yellow":"#FEBC2E","light-green":"#28C840","edge":"rgba(255,255,255,.14)","shadow":"rgba(0,0,0,.6)","shadow-soft":"rgba(0,0,0,.55)","backdrop":"rgba(0,0,0,.5)","track":"rgba(255,255,255,.18)","hover":"rgba(255,255,255,.04)","hover-2":"rgba(255,255,255,.05)","tint":"rgba(255,255,255,.07)","tint-2":"rgba(255,255,255,.08)","idle":"#5C646E","off-ring":"#6B737D","dash":"#4A515A","folder":"#7FA6D6","field":"#23272D","field-line":"#3A4048","field-off":"#1F2328","chip-line":"rgba(255,255,255,.16)","send-off":"#4A515A","todo-bg":"#2C3138","bar-2":"#1D2126","card":"#1E2227","fill":"#2A2F36","fill-2":"#363C44","fill-3":"#2E333A","rv-page":"#14171B","conn":"#2A2F36","col":"#1E2227","col-now":"#163330","failed-bg":"#2E1A12","code-bg":"#0E1115","code-ink":"#E4E7EB","panel":"rgba(36,40,46,.97)","scrim":"rgba(29,34,40,.72)","on-scrim":"#FFFFFF"} },
  { id: "paper", name: "Paper", character: "Warm cream pages and fountain-pen indigo; easy on the eyes for long reads.",
    light: {"page":"#E7DFD5","ink":"#272017","ink-2":"#6A6257","ink-3":"#726A5F","win":"#FFFAF4","side":"#F6EEE4","line":"#EBE4DA","teal":"#4B66B6","teal-soft":"#E7EEFF","on-teal":"#FFFFFF","on-ink":"#FFFAF4","wait":"#996102","wait-soft":"#FFF3D4","wait-line":"#F1DDA6","late":"#AB2C39","late-soft":"#FFE7DA","late-line":"#F6C9C2","brand":"#4B66B6","mark-jack":"#F2EAE0","mark-wait":"#C48509","focus":"#97B2F9","divider":"#D4CCC2","light-red":"#FF5F57","light-yellow":"#FEBC2E","light-green":"#28C840","edge":"rgba(0,0,0,.2)","shadow":"rgba(20,30,45,.45)","shadow-soft":"rgba(20,30,45,.4)","backdrop":"rgba(20,30,45,.25)","track":"rgba(0,0,0,.12)","hover":"rgba(0,0,0,.035)","hover-2":"rgba(0,0,0,.04)","tint":"rgba(0,0,0,.05)","tint-2":"rgba(0,0,0,.06)","idle":"#C2BAB0","off-ring":"#AFA89E","dash":"#C5BEB4","folder":"#6E93C2","field":"#FFFAF4","field-line":"#DED7CD","field-off":"#FDF5EA","chip-line":"rgba(0,0,0,.14)","send-off":"#B5AEA4","todo-bg":"#EFE7DD","bar-2":"#FFF9F2","card":"#FFFAF4","fill":"#F6EFE4","fill-2":"#E3DBD1","fill-3":"#EEE7DD","rv-page":"#FCF4EA","conn":"#F2EAE0","col":"#FBF3E9","col-now":"#ECF0FB","failed-bg":"#FFF8F4","code-bg":"#262119","code-ink":"#F0E6DA","panel":"rgba(255,249,242,.97)","scrim":"rgba(29,34,40,.72)","on-scrim":"#FFFFFF"},
    dark: {"page":"#1A140E","ink":"#F1E4D9","ink-2":"#B4A99E","ink-3":"#A79C91","win":"#261F19","side":"#2E2721","line":"#3F3831","teal":"#85A1FE","teal-soft":"#232A3F","on-teal":"#111624","on-ink":"#261F19","wait":"#F2B84B","wait-soft":"#33270D","wait-line":"#574215","late":"#FF8F66","late-soft":"#3A1E12","late-line":"#66331C","brand":"#85A1FE","mark-jack":"#17110B","mark-wait":"#F2B84B","focus":"#90AAFB","divider":"#4C443D","light-red":"#FF5F57","light-yellow":"#FEBC2E","light-green":"#28C840","edge":"rgba(255,255,255,.14)","shadow":"rgba(0,0,0,.6)","shadow-soft":"rgba(0,0,0,.55)","backdrop":"rgba(0,0,0,.5)","track":"rgba(255,255,255,.18)","hover":"rgba(255,255,255,.04)","hover-2":"rgba(255,255,255,.05)","tint":"rgba(255,255,255,.07)","tint-2":"rgba(255,255,255,.08)","idle":"#716961","off-ring":"#807870","dash":"#5E564E","folder":"#7FA6D6","field":"#332B25","field-line":"#4C443D","field-off":"#2E2721","chip-line":"rgba(255,255,255,.16)","send-off":"#5E564E","todo-bg":"#3D352E","bar-2":"#2C251F","card":"#2D2620","fill":"#3B332C","fill-2":"#484039","fill-3":"#3F3730","rv-page":"#221B15","conn":"#3B332C","col":"#2D2620","col-now":"#242C44","failed-bg":"#2E1A12","code-bg":"#1B150F","code-ink":"#F1E4D9","panel":"rgba(52,44,38,.97)","scrim":"rgba(29,34,40,.72)","on-scrim":"#FFFFFF"} },
  { id: "slate", name: "Slate", character: "Blue-grey polar night with frosted, quiet accents.",
    light: {"page":"#D4DDEA","ink":"#1B222B","ink-2":"#5C646F","ink-3":"#626A75","win":"#FAFCFF","side":"#E3ECF9","line":"#D8E2EF","teal":"#39718F","teal-soft":"#E4F0F7","on-teal":"#FFFFFF","on-ink":"#FAFCFF","wait":"#996102","wait-soft":"#FFF3D4","wait-line":"#F1DDA6","late":"#AB2C39","late-soft":"#FFE7DA","late-line":"#F6C9C2","brand":"#39718F","mark-jack":"#DFE9F5","mark-wait":"#C48509","focus":"#8EBCD7","divider":"#C1CBD7","light-red":"#FF5F57","light-yellow":"#FEBC2E","light-green":"#28C840","edge":"rgba(0,0,0,.2)","shadow":"rgba(20,30,45,.45)","shadow-soft":"rgba(20,30,45,.4)","backdrop":"rgba(20,30,45,.25)","track":"rgba(0,0,0,.12)","hover":"rgba(0,0,0,.035)","hover-2":"rgba(0,0,0,.04)","tint":"rgba(0,0,0,.05)","tint-2":"rgba(0,0,0,.06)","idle":"#AFB9C5","off-ring":"#9DA6B2","dash":"#B3BCC8","folder":"#6E93C2","field":"#FAFCFF","field-line":"#CBD5E1","field-off":"#F2F6FD","chip-line":"rgba(0,0,0,.14)","send-off":"#A3ACB8","todo-bg":"#DCE5F2","bar-2":"#F7FBFF","card":"#FAFCFF","fill":"#E3EDFA","fill-2":"#D0DAE6","fill-3":"#DBE5F2","rv-page":"#E8F2FF","conn":"#DFE9F5","col":"#E7F1FE","col-now":"#EBF2F6","failed-bg":"#FFF8F4","code-bg":"#181F28","code-ink":"#DFE9F6","panel":"rgba(247,251,255,.97)","scrim":"rgba(29,34,40,.72)","on-scrim":"#FFFFFF"},
    dark: {"page":"#18202D","ink":"#E0E7F5","ink-2":"#A4ABB8","ink-3":"#A6ADBA","win":"#242C3A","side":"#2C3443","line":"#3D4554","teal":"#69B2CE","teal-soft":"#1D2D34","on-teal":"#061921","on-ink":"#242C3A","wait":"#EBBA64","wait-soft":"#322712","wait-line":"#54431F","late":"#F59676","late-soft":"#372016","late-line":"#613626","brand":"#69B2CE","mark-jack":"#151C29","mark-wait":"#EBBA64","focus":"#7BB8D1","divider":"#4A5362","light-red":"#FF5F57","light-yellow":"#FEBC2E","light-green":"#28C840","edge":"rgba(255,255,255,.14)","shadow":"rgba(0,0,0,.6)","shadow-soft":"rgba(0,0,0,.55)","backdrop":"rgba(0,0,0,.5)","track":"rgba(255,255,255,.18)","hover":"rgba(255,255,255,.04)","hover-2":"rgba(255,255,255,.05)","tint":"rgba(255,255,255,.07)","tint-2":"rgba(255,255,255,.08)","idle":"#6E7888","off-ring":"#7E8798","dash":"#5B6474","folder":"#7FA6D6","field":"#303847","field-line":"#4A5362","field-off":"#2C3443","chip-line":"rgba(255,255,255,.16)","send-off":"#5B6474","todo-bg":"#3B4352","bar-2":"#2A3240","card":"#2B3341","fill":"#384150","fill-2":"#464E5E","fill-3":"#3D4554","rv-page":"#202735","conn":"#384150","col":"#2B3341","col-now":"#1E3037","failed-bg":"#2C1B14","code-bg":"#19212E","code-ink":"#E0E7F5","panel":"rgba(49,58,72,.97)","scrim":"rgba(29,34,40,.72)","on-scrim":"#FFFFFF"} },
  { id: "contrast", name: "High contrast", character: "Black on white and white on black; heavier lines, AAA text.",
    light: {"page":"#E4E6E9","ink":"#000000","ink-2":"#24282C","ink-3":"#343A40","win":"#FFFFFF","side":"#F1F2F4","line":"#8C939B","teal":"#0A3CC2","teal-soft":"#E3EAFF","on-teal":"#FFFFFF","on-ink":"#FFFFFF","wait":"#6E4300","wait-soft":"#FFF0C7","wait-line":"#B8862A","late":"#800032","late-soft":"#FFE3DA","late-line":"#C96A66","brand":"#0A3CC2","mark-jack":"#ECECEC","mark-wait":"#B87503","focus":"#0A3CC2","divider":"#6F767E","light-red":"#FF5F57","light-yellow":"#FEBC2E","light-green":"#28C840","edge":"rgba(0,0,0,.2)","shadow":"rgba(20,30,45,.45)","shadow-soft":"rgba(20,30,45,.4)","backdrop":"rgba(20,30,45,.25)","track":"rgba(0,0,0,.12)","hover":"rgba(0,0,0,.035)","hover-2":"rgba(0,0,0,.04)","tint":"rgba(0,0,0,.05)","tint-2":"rgba(0,0,0,.06)","idle":"#8C939B","off-ring":"#6F767E","dash":"#BFBFBF","folder":"#6E93C2","field":"#FFFFFF","field-line":"#6F767E","field-off":"#F6F6F6","chip-line":"rgba(0,0,0,.14)","send-off":"#AFAFAF","todo-bg":"#E8E8E8","bar-2":"#FAFAFA","card":"#FFFFFF","fill":"#EBEDF0","fill-2":"#C9CDD2","fill-3":"#E8E8E8","rv-page":"#F5F5F5","conn":"#ECECEC","col":"#F4F4F4","col-now":"#E3EAFF","failed-bg":"#FFF8F4","code-bg":"#212121","code-ink":"#E8E8E8","panel":"rgba(250,250,250,.97)","scrim":"rgba(29,34,40,.72)","on-scrim":"#FFFFFF"},
    dark: {"page":"#000000","ink":"#FFFFFF","ink-2":"#E2E5E8","ink-3":"#CDD1D6","win":"#000000","side":"#101113","line":"#6B7178","teal":"#9CC0FF","teal-soft":"#0D1F45","on-teal":"#000000","on-ink":"#1B1B1B","wait":"#FFD066","wait-soft":"#2E2200","wait-line":"#8A6A1E","late":"#FF9B82","late-soft":"#3A0F05","late-line":"#9A4632","brand":"#9CC0FF","mark-jack":"#0D0D0D","mark-wait":"#FFD066","focus":"#9CC0FF","divider":"#8A9097","light-red":"#FF5F57","light-yellow":"#FEBC2E","light-green":"#28C840","edge":"rgba(255,255,255,.14)","shadow":"rgba(0,0,0,.6)","shadow-soft":"rgba(0,0,0,.55)","backdrop":"rgba(0,0,0,.5)","track":"rgba(255,255,255,.18)","hover":"rgba(255,255,255,.04)","hover-2":"rgba(255,255,255,.05)","tint":"rgba(255,255,255,.07)","tint-2":"rgba(255,255,255,.08)","idle":"#6B7178","off-ring":"#8A9097","dash":"#505050","folder":"#7FA6D6","field":"#0E0F11","field-line":"#8A9097","field-off":"#232323","chip-line":"rgba(255,255,255,.16)","send-off":"#505050","todo-bg":"#303030","bar-2":"#0A0A0B","card":"#0A0A0B","fill":"#1C1E21","fill-2":"#34383D","fill-3":"#323232","rv-page":"#171717","conn":"#2F2F2F","col":"#222222","col-now":"#0D1F45","failed-bg":"#2E1A12","code-bg":"#111111","code-ink":"#E7E7E7","panel":"rgba(40,40,40,.97)","scrim":"rgba(29,34,40,.72)","on-scrim":"#FFFFFF"} },
  { id: "solar", name: "Solar", character: "Sunbaked parchment by day, deep teal-navy by night, violet accent.",
    light: {"page":"#E4DCC5","ink":"#252117","ink-2":"#676357","ink-3":"#6D695C","win":"#FFFAEB","side":"#F3EBD4","line":"#E8E1CA","teal":"#5F61B0","teal-soft":"#EAECFF","on-teal":"#FFFFFF","on-ink":"#FFFAEB","wait":"#926500","wait-soft":"#FBF4D4","wait-line":"#EBE0A7","late":"#AA2B3B","late-soft":"#FFE7DA","late-line":"#F6C9C3","brand":"#5F61B0","mark-jack":"#EFE8D0","mark-wait":"#BC8A00","focus":"#A8AEF3","divider":"#D1C9B3","light-red":"#FF5F57","light-yellow":"#FEBC2E","light-green":"#28C840","edge":"rgba(0,0,0,.2)","shadow":"rgba(20,30,45,.45)","shadow-soft":"rgba(20,30,45,.4)","backdrop":"rgba(20,30,45,.25)","track":"rgba(0,0,0,.12)","hover":"rgba(0,0,0,.035)","hover-2":"rgba(0,0,0,.04)","tint":"rgba(0,0,0,.05)","tint-2":"rgba(0,0,0,.06)","idle":"#BFB7A1","off-ring":"#ADA58F","dash":"#C3BBA5","folder":"#6E93C2","field":"#FFFAEB","field-line":"#DBD4BD","field-off":"#FEF6DE","chip-line":"rgba(0,0,0,.14)","send-off":"#B3AB95","todo-bg":"#ECE4CD","bar-2":"#FFFAEB","card":"#FFFAEB","fill":"#F3ECD4","fill-2":"#E0D9C1","fill-3":"#EBE4CD","rv-page":"#F9F1D9","conn":"#EFE8D0","col":"#F8F0D8","col-now":"#EEF0FA","failed-bg":"#FFF8F4","code-bg":"#241E0C","code-ink":"#EDE8D9","panel":"rgba(255,250,235,.97)","scrim":"rgba(29,34,40,.72)","on-scrim":"#FFFFFF"},
    dark: {"page":"#00232C","ink":"#EDE7D5","ink-2":"#B1AB9A","ink-3":"#B2AD9C","win":"#02303B","side":"#0D3944","line":"#204A55","teal":"#999AFB","teal-soft":"#27283E","on-teal":"#141524","on-ink":"#02303B","wait":"#E8BD49","wait-soft":"#31280D","wait-line":"#534415","late":"#FF8F66","late-soft":"#3A1E12","late-line":"#66331C","brand":"#999AFB","mark-jack":"#001F27","mark-wait":"#E8BD49","focus":"#A2A4F8","divider":"#2E5863","light-red":"#FF5F57","light-yellow":"#FEBC2E","light-green":"#28C840","edge":"rgba(255,255,255,.14)","shadow":"rgba(0,0,0,.6)","shadow-soft":"rgba(0,0,0,.55)","backdrop":"rgba(0,0,0,.5)","track":"rgba(255,255,255,.18)","hover":"rgba(255,255,255,.04)","hover-2":"rgba(255,255,255,.05)","tint":"rgba(255,255,255,.07)","tint-2":"rgba(255,255,255,.08)","idle":"#537D8A","off-ring":"#638D99","dash":"#406A75","folder":"#7FA6D6","field":"#123D48","field-line":"#2E5863","field-off":"#0D3944","chip-line":"rgba(255,255,255,.16)","send-off":"#406A75","todo-bg":"#1E4853","bar-2":"#0A3641","card":"#0B3842","fill":"#1C4651","fill-2":"#2A535F","fill-3":"#204A55","rv-page":"#002B36","conn":"#1C4651","col":"#0B3842","col-now":"#2A2A43","failed-bg":"#2E1A12","code-bg":"#00242D","code-ink":"#EDE7D5","panel":"rgba(19,62,73,.97)","scrim":"rgba(29,34,40,.72)","on-scrim":"#FFFFFF"} },
  { id: "forest", name: "Forest", character: "Sage greys and pine green; late turns crimson so it never reads as green.",
    light: {"page":"#DCE2DB","ink":"#1E231C","ink-2":"#5F655D","ink-3":"#676E65","win":"#FFFFFF","side":"#EBF1EA","line":"#E1E7DF","teal":"#00663E","teal-soft":"#E2F3E8","on-teal":"#FFFFFF","on-ink":"#FFFFFF","wait":"#996102","wait-soft":"#FFF3D4","wait-line":"#F1DDA6","late":"#B8365E","late-soft":"#FFE5E5","late-line":"#FAC4C4","brand":"#00663E","mark-jack":"#E8EEE6","mark-wait":"#C48509","focus":"#84C69F","divider":"#C9D0C8","light-red":"#FF5F57","light-yellow":"#FEBC2E","light-green":"#28C840","edge":"rgba(0,0,0,.2)","shadow":"rgba(20,30,45,.45)","shadow-soft":"rgba(20,30,45,.4)","backdrop":"rgba(20,30,45,.25)","track":"rgba(0,0,0,.12)","hover":"rgba(0,0,0,.035)","hover-2":"rgba(0,0,0,.04)","tint":"rgba(0,0,0,.05)","tint-2":"rgba(0,0,0,.06)","idle":"#B8BDB6","off-ring":"#A5ABA4","dash":"#BBC1BA","folder":"#6E93C2","field":"#FFFFFF","field-line":"#D4DAD2","field-off":"#F4F7F3","chip-line":"rgba(0,0,0,.14)","send-off":"#ABB1AA","todo-bg":"#E4EAE3","bar-2":"#F8FBF7","card":"#FAFDF9","fill":"#ECF2EA","fill-2":"#D9DFD7","fill-3":"#E4EAE2","rv-page":"#F1F7F0","conn":"#E8EEE6","col":"#F0F6EF","col-now":"#EAF3ED","failed-bg":"#FFF8F7","code-bg":"#1F231E","code-ink":"#E3EBE1","panel":"rgba(248,251,247,.97)","scrim":"rgba(29,34,40,.72)","on-scrim":"#FFFFFF"},
    dark: {"page":"#0B150E","ink":"#DDEBE1","ink-2":"#A2AFA6","ink-3":"#94A198","win":"#162019","side":"#1E2821","line":"#2D3831","teal":"#4CB483","teal-soft":"#1A3025","on-teal":"#091B12","on-ink":"#162019","wait":"#F2B84B","wait-soft":"#33270D","wait-line":"#574215","late":"#FF87A3","late-soft":"#3A1C21","late-line":"#672F39","brand":"#4CB483","mark-jack":"#08110B","mark-wait":"#F2B84B","focus":"#6DC397","divider":"#3A453D","light-red":"#FF5F57","light-yellow":"#FEBC2E","light-green":"#28C840","edge":"rgba(255,255,255,.14)","shadow":"rgba(0,0,0,.6)","shadow-soft":"rgba(0,0,0,.55)","backdrop":"rgba(0,0,0,.5)","track":"rgba(255,255,255,.18)","hover":"rgba(255,255,255,.04)","hover-2":"rgba(255,255,255,.05)","tint":"rgba(255,255,255,.07)","tint-2":"rgba(255,255,255,.08)","idle":"#5D6A61","off-ring":"#6C7970","dash":"#4B574E","folder":"#7FA6D6","field":"#212C25","field-line":"#3A453D","field-off":"#1D2821","chip-line":"rgba(255,255,255,.16)","send-off":"#4B574E","todo-bg":"#2B362F","bar-2":"#1B261F","card":"#1C2720","fill":"#29342D","fill-2":"#364139","fill-3":"#2D3831","rv-page":"#121C15","conn":"#29342D","col":"#1C2720","col-now":"#1B3326","failed-bg":"#2E181C","code-bg":"#0C160F","code-ink":"#DDEBE1","panel":"rgba(34,45,38,.97)","scrim":"rgba(29,34,40,.72)","on-scrim":"#FFFFFF"} },
  { id: "dusk", name: "Dusk", character: "Lavender greys and a plum night sky, orchid accent.",
    light: {"page":"#E1DFE7","ink":"#232028","ink-2":"#64616B","ink-3":"#6C6973","win":"#FFFFFF","side":"#F0EEF6","line":"#E6E3EC","teal":"#7C53AF","teal-soft":"#F1EAFF","on-teal":"#FFFFFF","on-ink":"#FFFFFF","wait":"#996102","wait-soft":"#FFF3D4","wait-line":"#F1DDA6","late":"#AB2C39","late-soft":"#FFE7DA","late-line":"#F6C9C2","brand":"#7C53AF","mark-jack":"#EDEAF3","mark-wait":"#C48509","focus":"#C2A2F3","divider":"#CECCD4","light-red":"#FF5F57","light-yellow":"#FEBC2E","light-green":"#28C840","edge":"rgba(0,0,0,.2)","shadow":"rgba(20,30,45,.45)","shadow-soft":"rgba(20,30,45,.4)","backdrop":"rgba(20,30,45,.25)","track":"rgba(0,0,0,.12)","hover":"rgba(0,0,0,.035)","hover-2":"rgba(0,0,0,.04)","tint":"rgba(0,0,0,.05)","tint-2":"rgba(0,0,0,.06)","idle":"#BCBAC2","off-ring":"#AAA8B0","dash":"#C0BEC6","folder":"#6E93C2","field":"#FFFFFF","field-line":"#D9D6DF","field-off":"#F6F5F9","chip-line":"rgba(0,0,0,.14)","send-off":"#B0AEB6","todo-bg":"#E9E7EF","bar-2":"#FBF9FE","card":"#FDFBFF","fill":"#F1EEF7","fill-2":"#DEDBE4","fill-3":"#E9E6EF","rv-page":"#F6F3FC","conn":"#EDEAF3","col":"#F5F2FB","col-now":"#F2EEFA","failed-bg":"#FFF8F4","code-bg":"#222027","code-ink":"#E9E6F1","panel":"rgba(251,249,254,.97)","scrim":"rgba(29,34,40,.72)","on-scrim":"#FFFFFF"},
    dark: {"page":"#161120","ink":"#E8E4F3","ink-2":"#ACA9B6","ink-3":"#9E9BA8","win":"#211C2C","side":"#292435","line":"#3A3546","teal":"#BD8AF8","teal-soft":"#30253E","on-teal":"#1A1322","on-ink":"#211C2C","wait":"#F2B84B","wait-soft":"#33270D","wait-line":"#574215","late":"#FF8F66","late-soft":"#3A1E12","late-line":"#66331C","brand":"#BD8AF8","mark-jack":"#130E1C","mark-wait":"#F2B84B","focus":"#C196F6","divider":"#464153","light-red":"#FF5F57","light-yellow":"#FEBC2E","light-green":"#28C840","edge":"rgba(255,255,255,.14)","shadow":"rgba(0,0,0,.6)","shadow-soft":"rgba(0,0,0,.55)","backdrop":"rgba(0,0,0,.5)","track":"rgba(255,255,255,.18)","hover":"rgba(255,255,255,.04)","hover-2":"rgba(255,255,255,.05)","tint":"rgba(255,255,255,.07)","tint-2":"rgba(255,255,255,.08)","idle":"#6B6578","off-ring":"#7A7588","dash":"#585265","folder":"#7FA6D6","field":"#2D2839","field-line":"#464153","field-off":"#292434","chip-line":"rgba(255,255,255,.16)","send-off":"#585265","todo-bg":"#373243","bar-2":"#272232","card":"#282333","fill":"#353041","fill-2":"#423D4F","fill-3":"#393445","rv-page":"#1D1828","conn":"#353041","col":"#282333","col-now":"#332642","failed-bg":"#2E1A12","code-bg":"#171221","code-ink":"#E8E4F3","panel":"rgba(46,42,58,.97)","scrim":"rgba(29,34,40,.72)","on-scrim":"#FFFFFF"} },
  { id: "graphite", name: "Graphite", character: "Pencil-grey, no hue at all; colour only where it means something.",
    light: {"page":"#E0E0E0","ink":"#212121","ink-2":"#636363","ink-3":"#6B6B6B","win":"#FFFFFF","side":"#EFEFEF","line":"#E5E5E5","teal":"#626466","teal-soft":"#E1E2E4","on-teal":"#FFFFFF","on-ink":"#FFFFFF","wait":"#996102","wait-soft":"#FFF3D4","wait-line":"#F1DDA6","late":"#AB2C39","late-soft":"#FFE7DA","late-line":"#F6C9C2","brand":"#626466","mark-jack":"#ECECEC","mark-wait":"#C48509","focus":"#B3B5B7","divider":"#CDCDCD","light-red":"#FF5F57","light-yellow":"#FEBC2E","light-green":"#28C840","edge":"rgba(0,0,0,.2)","shadow":"rgba(20,30,45,.45)","shadow-soft":"rgba(20,30,45,.4)","backdrop":"rgba(20,30,45,.25)","track":"rgba(0,0,0,.12)","hover":"rgba(0,0,0,.035)","hover-2":"rgba(0,0,0,.04)","tint":"rgba(0,0,0,.05)","tint-2":"rgba(0,0,0,.06)","idle":"#BBBBBB","off-ring":"#A9A9A9","dash":"#BFBFBF","folder":"#6E93C2","field":"#FFFFFF","field-line":"#D8D8D8","field-off":"#F6F6F6","chip-line":"rgba(0,0,0,.14)","send-off":"#AFAFAF","todo-bg":"#E8E8E8","bar-2":"#FAFAFA","card":"#FCFCFC","fill":"#F0F0F0","fill-2":"#DCDCDC","fill-3":"#E8E8E8","rv-page":"#F5F5F5","conn":"#ECECEC","col":"#F4F4F4","col-now":"#E9EAEB","failed-bg":"#FFF8F4","code-bg":"#212121","code-ink":"#E8E8E8","panel":"rgba(250,250,250,.97)","scrim":"rgba(29,34,40,.72)","on-scrim":"#FFFFFF"},
    dark: {"page":"#131313","ink":"#E7E7E7","ink-2":"#ABABAB","ink-3":"#9D9D9D","win":"#1E1E1E","side":"#262626","line":"#363636","teal":"#A4A7AA","teal-soft":"#38393B","on-teal":"#0C1824","on-ink":"#1E1E1E","wait":"#F2B84B","wait-soft":"#33270D","wait-line":"#574215","late":"#FF8F66","late-soft":"#3A1E12","late-line":"#66331C","brand":"#A4A7AA","mark-jack":"#101010","mark-wait":"#F2B84B","focus":"#ACAEB1","divider":"#434343","light-red":"#FF5F57","light-yellow":"#FEBC2E","light-green":"#28C840","edge":"rgba(255,255,255,.14)","shadow":"rgba(0,0,0,.6)","shadow-soft":"rgba(0,0,0,.55)","backdrop":"rgba(0,0,0,.5)","track":"rgba(255,255,255,.18)","hover":"rgba(255,255,255,.04)","hover-2":"rgba(255,255,255,.05)","tint":"rgba(255,255,255,.07)","tint-2":"rgba(255,255,255,.08)","idle":"#676767","off-ring":"#767676","dash":"#545454","folder":"#7FA6D6","field":"#2A2A2A","field-line":"#434343","field-off":"#262626","chip-line":"rgba(255,255,255,.16)","send-off":"#545454","todo-bg":"#343434","bar-2":"#242424","card":"#252525","fill":"#323232","fill-2":"#3F3F3F","fill-3":"#363636","rv-page":"#1A1A1A","conn":"#323232","col":"#252525","col-now":"#2E2F31","failed-bg":"#2E1A12","code-bg":"#141414","code-ink":"#E7E7E7","panel":"rgba(43,43,43,.97)","scrim":"rgba(29,34,40,.72)","on-scrim":"#FFFFFF"} },
  { id: "rose", name: "Rose", character: "Blush paper and raspberry; late stays brick-red so the two never blur.",
    light: {"page":"#E8DDDE","ink":"#281F20","ink-2":"#6C6061","ink-3":"#746869","win":"#FFFFFF","side":"#F7ECED","line":"#EDE2E3","teal":"#AC4772","teal-soft":"#FFE6EE","on-teal":"#FFFFFF","on-ink":"#FFFFFF","wait":"#996102","wait-soft":"#FFF3D4","wait-line":"#F1DDA6","late":"#A33534","late-soft":"#FDE8D8","late-line":"#F3CBAC","brand":"#AC4772","mark-jack":"#F4E9EA","mark-wait":"#C48509","focus":"#EE96B7","divider":"#D5CACC","light-red":"#FF5F57","light-yellow":"#FEBC2E","light-green":"#28C840","edge":"rgba(0,0,0,.2)","shadow":"rgba(20,30,45,.45)","shadow-soft":"rgba(20,30,45,.4)","backdrop":"rgba(20,30,45,.25)","track":"rgba(0,0,0,.12)","hover":"rgba(0,0,0,.035)","hover-2":"rgba(0,0,0,.04)","tint":"rgba(0,0,0,.05)","tint-2":"rgba(0,0,0,.06)","idle":"#C3B8BA","off-ring":"#B1A6A7","dash":"#C7BCBD","folder":"#6E93C2","field":"#FFFFFF","field-line":"#E0D5D6","field-off":"#FAF4F5","chip-line":"rgba(0,0,0,.14)","send-off":"#B7ACAD","todo-bg":"#F0E5E6","bar-2":"#FEF9F9","card":"#FFFBFB","fill":"#F8EDEE","fill-2":"#E4DADB","fill-3":"#F0E5E6","rv-page":"#FDF2F3","conn":"#F4E9EA","col":"#FCF1F2","col-now":"#FBECF1","failed-bg":"#FEF8F3","code-bg":"#271F20","code-ink":"#F2E4E5","panel":"rgba(254,249,249,.97)","scrim":"rgba(29,34,40,.72)","on-scrim":"#FFFFFF"},
    dark: {"page":"#1B0F13","ink":"#F3E2E7","ink-2":"#B6A6AC","ink-3":"#A8989E","win":"#271A1F","side":"#2F2227","line":"#403237","teal":"#DB6B9D","teal-soft":"#3C212C","on-teal":"#211118","on-ink":"#271A1F","wait":"#F2B84B","wait-soft":"#33270D","wait-line":"#574215","late":"#FC9262","late-soft":"#391F0F","late-line":"#64351A","brand":"#DB6B9D","mark-jack":"#180C10","mark-wait":"#F2B84B","focus":"#ED8AB4","divider":"#4D3F44","light-red":"#FF5F57","light-yellow":"#FEBC2E","light-green":"#28C840","edge":"rgba(255,255,255,.14)","shadow":"rgba(0,0,0,.6)","shadow-soft":"rgba(0,0,0,.55)","backdrop":"rgba(0,0,0,.5)","track":"rgba(255,255,255,.18)","hover":"rgba(255,255,255,.04)","hover-2":"rgba(255,255,255,.05)","tint":"rgba(255,255,255,.07)","tint-2":"rgba(255,255,255,.08)","idle":"#726268","off-ring":"#827177","dash":"#5F5055","folder":"#7FA6D6","field":"#34262B","field-line":"#4D3F44","field-off":"#2F2227","chip-line":"rgba(255,255,255,.16)","send-off":"#5F5055","todo-bg":"#3E3035","bar-2":"#2D2025","card":"#2E2126","fill":"#3C2E33","fill-2":"#493B40","fill-3":"#403237","rv-page":"#23161B","conn":"#3C2E33","col":"#2E2126","col-now":"#40232F","failed-bg":"#2D1B10","code-bg":"#1C1015","code-ink":"#F3E2E7","panel":"rgba(53,39,44,.97)","scrim":"rgba(29,34,40,.72)","on-scrim":"#FFFFFF"} },
  { id: "ocean", name: "Ocean", character: "Sea-glass blues by day, deep navy by night, a bright azure accent.",
    light: {"page":"#D4E3EC","ink":"#18232A","ink-2":"#58656D","ink-3":"#606E75","win":"#FFFFFF","side":"#E3F2FB","line":"#D8E8F0","teal":"#2B6BBC","teal-soft":"#E3EFFF","on-teal":"#FFFFFF","on-ink":"#FFFFFF","wait":"#996102","wait-soft":"#FFF3D4","wait-line":"#F1DDA6","late":"#AB2C39","late-soft":"#FFE7DA","late-line":"#F6C9C2","brand":"#2B6BBC","mark-jack":"#DFEEF7","mark-wait":"#C48509","focus":"#82B7FE","divider":"#C1D0D9","light-red":"#FF5F57","light-yellow":"#FEBC2E","light-green":"#28C840","edge":"rgba(0,0,0,.2)","shadow":"rgba(20,30,45,.45)","shadow-soft":"rgba(20,30,45,.4)","backdrop":"rgba(20,30,45,.25)","track":"rgba(0,0,0,.12)","hover":"rgba(0,0,0,.035)","hover-2":"rgba(0,0,0,.04)","tint":"rgba(0,0,0,.05)","tint-2":"rgba(0,0,0,.06)","idle":"#AFBEC6","off-ring":"#9DACB4","dash":"#B3C2CA","folder":"#6E93C2","field":"#FFFFFF","field-line":"#CCDBE3","field-off":"#F0F7FC","chip-line":"rgba(0,0,0,.14)","send-off":"#A3B2BA","todo-bg":"#DCEBF4","bar-2":"#F5FBFF","card":"#F9FDFF","fill":"#E3F3FB","fill-2":"#D0DFE8","fill-3":"#DBEBF3","rv-page":"#EAF8FF","conn":"#DFEEF7","col":"#E8F7FF","col-now":"#E9F1FC","failed-bg":"#FFF8F4","code-bg":"#18232A","code-ink":"#DBEBF3","panel":"rgba(245,251,255,.97)","scrim":"rgba(29,34,40,.72)","on-scrim":"#FFFFFF"},
    dark: {"page":"#041424","ink":"#DDE8F4","ink-2":"#A2ACB7","ink-3":"#949EA9","win":"#0E2030","side":"#162839","line":"#26384A","teal":"#5CAAFF","teal-soft":"#192C41","on-teal":"#0C1724","on-ink":"#0E2030","wait":"#F2B84B","wait-soft":"#33270D","wait-line":"#574215","late":"#FF8F66","late-soft":"#3A1E12","late-line":"#66331C","brand":"#5CAAFF","mark-jack":"#021120","mark-wait":"#F2B84B","focus":"#6DB2FF","divider":"#324558","light-red":"#FF5F57","light-yellow":"#FEBC2E","light-green":"#28C840","edge":"rgba(255,255,255,.14)","shadow":"rgba(0,0,0,.6)","shadow-soft":"rgba(0,0,0,.55)","backdrop":"rgba(0,0,0,.5)","track":"rgba(255,255,255,.18)","hover":"rgba(255,255,255,.04)","hover-2":"rgba(255,255,255,.05)","tint":"rgba(255,255,255,.07)","tint-2":"rgba(255,255,255,.08)","idle":"#566A7E","off-ring":"#64798D","dash":"#43576A","folder":"#7FA6D6","field":"#1A2C3D","field-line":"#324558","field-off":"#162839","chip-line":"rgba(255,255,255,.16)","send-off":"#43576A","todo-bg":"#243648","bar-2":"#142637","card":"#152738","fill":"#223446","fill-2":"#2E4154","fill-3":"#26384A","rv-page":"#0A1B2C","conn":"#223446","col":"#152738","col-now":"#192E46","failed-bg":"#2E1A12","code-bg":"#041525","code-ink":"#DDE8F4","panel":"rgba(27,45,62,.97)","scrim":"rgba(29,34,40,.72)","on-scrim":"#FFFFFF"} }
];

export const TOKENS: readonly string[] = Object.keys(PALETTES[0].light);

export function appearanceOf(s: { appearance?: Partial<Settings['appearance']> }): Settings['appearance'] {
  const a = s.appearance ?? {};
  return {
    palette: typeof a.palette === 'string' ? a.palette : 'switchboard',
    mode: a.mode === 'light' || a.mode === 'dark' || a.mode === 'system' ? a.mode : 'system',
    markFollowsAccent: typeof a.markFollowsAccent === 'boolean' ? a.markFollowsAccent : true,
    customPalettes: Array.isArray(a.customPalettes) ? a.customPalettes : []
  };
}

export function isColour(token: string, v: unknown): v is string {
  if (typeof v !== 'string') return false;
  const trimmed = v.trim();
  if (!Object.hasOwn(PALETTES[0].light, token)) return false;
  const base = PALETTES[0].light[token];

  if (base.startsWith('#')) {
    return /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(trimmed);
  } else {
    return /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(trimmed) ||
           /^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(?:,\s*(?:0|1|0?\.\d+)\s*)?\)$/.test(trimmed);
  }
}

export function normColour(v: string): string {
  const trimmed = v.trim();
  if (/^#[0-9a-f]{3}$/i.test(trimmed)) {
    const r = trimmed[1];
    const g = trimmed[2];
    const b = trimmed[3];
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  if (/^#[0-9a-f]{6}$/i.test(trimmed)) {
    return trimmed.toUpperCase();
  }
  return trimmed;
}

export function customToPalette(c: unknown): Palette | null {
  if (typeof c !== 'object' || c === null) return null;
  const obj = c as Record<string, unknown>;

  if (typeof obj.id !== 'string' || !/^custom:[a-z0-9-]{1,40}$/.test(obj.id)) return null;

  const basedOn = typeof obj.basedOn === 'string' ? obj.basedOn : '';
  const base = PALETTES.find((p) => p.id === basedOn) ?? PALETTES[0];

  const buildMode = (modeData: unknown, baseMode: Tokens): Tokens => {
    const result: Tokens = {};
    for (const token of TOKENS) {
      const customValue = typeof modeData === 'object' && modeData !== null
        ? (modeData as Record<string, unknown>)[token]
        : undefined;

      if (isColour(token, customValue)) {
        result[token] = normColour(customValue);
      } else {
        result[token] = baseMode[token];
      }
    }
    return result;
  };

  const light = buildMode(obj.light, base.light);
  const dark = buildMode(obj.dark, base.dark);

  let name = typeof obj.name === 'string' ? String(obj.name).trim() : '';
  if (name.length > 40) name = name.slice(0, 40);
  if (!name) name = 'Untitled palette';

  return {
    id: obj.id,
    name,
    character: `Your palette, based on ${base.name}.`,
    light,
    dark
  };
}

export function customPalettes(a: Settings['appearance']): Palette[] {
  const seen = new Set<string>();
  const result: Palette[] = [];

  for (const c of a.customPalettes) {
    const p = customToPalette(c);
    if (p && !seen.has(p.id)) {
      seen.add(p.id);
      result.push(p);
    }
  }

  return result;
}

export function resolvePalette(a: Settings['appearance']): Palette {
  const builtin = PALETTES.find((p) => p.id === a.palette);
  if (builtin) return builtin;

  const custom = customPalettes(a).find((p) => p.id === a.palette);
  if (custom) return custom;

  return PALETTES[0];
}

export function paletteCss(p: Palette, markFollowsAccent: boolean): string {
  const buildBlock = (tokens: Tokens, markTokens: { accent: string; dot: string; tile: string }): string => {
    let css = '';
    for (const token of TOKENS) {
      css += `--${token}:${tokens[token]};`;
    }
    css += `--mark-accent:${markTokens.accent};`;
    css += `--mark-dot:${markTokens.dot};`;
    css += `--brand-tile:${markTokens.tile};`;
    return css;
  };

  const lightMark = markFollowsAccent
    ? { accent: 'var(--teal)', dot: 'var(--mark-wait)', tile: 'var(--brand)' }
    : { accent: PALETTES[0].light.teal, dot: PALETTES[0].light['mark-wait'], tile: PALETTES[0].light.brand };

  const darkMark = markFollowsAccent
    ? { accent: 'var(--teal)', dot: 'var(--mark-wait)', tile: 'var(--brand)' }
    : { accent: PALETTES[0].dark.teal, dot: PALETTES[0].dark['mark-wait'], tile: PALETTES[0].dark.brand };

  const lightBlock = buildBlock(p.light, lightMark);
  const darkBlock = buildBlock(p.dark, darkMark);

  return `:root:root{${lightBlock}}@media (prefers-color-scheme: dark){:root:root{${darkBlock}}}`;
}

export function customId(name: string, taken: Iterable<string>): string {
  const slug = (s: string, maxLen: number): string => {
    let result = s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    if (result.length > maxLen) result = result.slice(0, maxLen).replace(/-+$/, '');
    return result || 'palette';
  };

  const takenSet = new Set(taken);
  const base = `custom:${slug(name, 40)}`;

  if (!takenSet.has(base)) return base;

  for (let i = 2; ; i++) {
    const suffix = `-${i}`;
    const baseSlug = slug(name, 40 - suffix.length);
    const candidate = `custom:${baseSlug}${suffix}`;
    if (!takenSet.has(candidate)) return candidate;
  }
}

