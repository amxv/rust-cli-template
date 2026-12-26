// Bootstrap edits only this block. Everything below it is yours to change.
const generatedIdentity = {
  name: "mycli",
  strapline: "A Rust command-line tool",
  description: "A Rust command-line tool",
  repoUrl: "https://github.com/amxv/rust-cli-template",
  footerText: "A Rust command-line tool",
  installCommand: "npm install -g mycli"
} as const;

export const siteConfig = {
  name: generatedIdentity.name,
  strapline: generatedIdentity.strapline,
  description: generatedIdentity.description,
  repoUrl: generatedIdentity.repoUrl,
  installCommand: generatedIdentity.installCommand,
  accentColor: "#b7410e",
  accentColorDark: "#f28c52",
  footerSections: [
    {
      title: generatedIdentity.name,
      text: generatedIdentity.footerText
    },
    {
      title: "Install",
      text: generatedIdentity.installCommand
    },
    {
      title: "Repository",
      linkPrefix: "Source: ",
      linkHref: generatedIdentity.repoUrl,
      linkLabel: generatedIdentity.repoUrl.replace("https://", "")
    }
  ]
} as const;

// Every docs page names one of these as its category.
export const docCategories = ["Start", "Reference"] as const;

export const primaryNav = [
  { href: "/docs", label: "Docs" },
  { href: siteConfig.repoUrl, label: "GitHub", external: true }
];
