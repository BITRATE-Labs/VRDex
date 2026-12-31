import type { StorybookConfig } from "@storybook/nextjs-vite";

const config: StorybookConfig = {
  staticDirs: [{ from: "../public/test-media/discovery", to: "/test-media/discovery" }],
  stories: ["../src/components/**/*.stories.@(ts|tsx|mdx)", "../src/app/_components/**/*.stories.@(ts|tsx|mdx)"],
  addons: ["@storybook/addon-a11y"],
  framework: {
    name: "@storybook/nextjs-vite",
    options: {},
  },
  core: {
    disableTelemetry: true,
  },
};

export default config;
