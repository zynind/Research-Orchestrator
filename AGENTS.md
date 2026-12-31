# The website of Research Orchestrator

Plain HTML and CSS, no build. A push to this branch publishes it. `oauth-client.json` is the client ID that Undermind reads: keep its address and content.

The guide is `docs/index.html`. Every button and tab it names must exist in the app under that name. Publishing also writes it as Markdown for language models. `llms.txt` sums the app up for them: change it when the app does.

## Design

- **Shape**: one corner radius per kind of component, larger for larger ones. The inner radius follows the outer radius and the spacing between them. No pill-shaped buttons and tags.
- **Spacing**: 4, 8, 12, 16, 24, 32, 48 pixels; 72 or 96 only between sections. Less within a group than between groups. Text never touches the edge of a card, and no large space is empty without a reason.
- **Alignment**: headings, text, icons, and buttons share one left edge. Icons of a kind have one size and one stroke.
- **Layout**: no page of equal cards, no card in a card, no border that separates nothing.
- **Type**: one focal point per section. Bold only for headings and names. Secondary text is dimmer but easy to read. Numbers line up.
- **Decoration**: soft shadows or none, no glow, no colored tile behind every icon. A state has an icon or a word, not only a color.
- **Identity**: only real content. No invented figures, reviews, or features.

Before a push, open the page in a browser at the width of a computer, a tablet, and a phone, and look at screenshots of all of it.
