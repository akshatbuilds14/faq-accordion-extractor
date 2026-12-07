# FAQ Accordion Extractor

A Chrome extension that discovers and extracts FAQ questions and answers from websites.

## Features

- Extracts FAQs from accordion sections and FAQ-style content.
- Automatically discovers website pages through XML sitemaps.
- Supports sitemap indexes and `robots.txt` sitemap references.
- Crawls pages on the same domain.
- Avoids duplicate page processing.
- Skips pages that fail to load and continues crawling.
- Exports extracted FAQ data to CSV.
- Supports manually supplied page URLs.

## Installation

1. Download or clone this repository.
2. Open Google Chrome and visit `chrome://extensions/`.
3. Enable **Developer mode**.
4. Click **Load unpacked**.
5. Select the extension folder.

## How to Use

1. Open the extension.
2. Enter the website or start the sitemap-based crawl.
3. Let the extension discover and process eligible pages.
4. Review the extracted FAQ questions and answers.
5. Export the results as a CSV file.

## Version

**3.6.2**

## Technologies

- JavaScript
- HTML
- CSS
- Chrome Extensions API

## Note

Crawling depends on publicly accessible pages and sitemap availability. Some websites may restrict automated access or use FAQ structures that cannot be detected.

## Author

[akshatbuilds14](https://github.com/akshatbuilds14)
