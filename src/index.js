const fs = require('fs');
const path = require('path');
const axios = require('axios');
const config = require('../config.json');

const CONFIG = {
    PARENT_URL: config.PARENT_URL,
    CHECK_INTERVAL: config.CHECK_INTERVAL, // 24 hours
};

// API Configuration
const API_CONFIG = {
    BASE_URL: 'https://app.ecwid.com/storefront/api/v1/16738130/catalog/search',
    AUTH_TOKEN: 'eyJ0eXAiOiJKV1QiLCJhbGciOiJIUzI1NiJ9.eyJoYXNDaGVja291dCI6dHJ1ZSwiaGFzUHJldmlvdXNDaGVja291dCI6ZmFsc2UsInN1YiI6IjlDSEtzMGxUVUtoUnRXbW0iLCJoYXNDdXN0b21lciI6ZmFsc2V9.Mx7mDrtOOV-dsRa89mCzwJ_m2PgDtDIgATG20b6M5wQ'
};

// Make API request to search endpoint with retry logic
const makeSearchRequest = async (offset = 0, limit = null, retries = 3) => {
    for (let attempt = 1; attempt <= retries; attempt++) {
        try {
            if (attempt > 1) {
                const delay = Math.min(1000 * Math.pow(2, attempt - 2), 10000); // Exponential backoff, max 10s
                console.log(`Retrying request (attempt ${attempt}/${retries}) after ${delay}ms...`);
                await new Promise(resolve => setTimeout(resolve, delay));
            }

            console.log(`Making API request: offset=${offset}, limit=${limit || 'unlimited'}`);

            const requestBody = {};
            if (offset > 0) {
                requestBody.offset = offset;
            }
            // Only include limit if specified, otherwise let API return all
            if (limit !== null) {
                requestBody.limit = limit;
            }

            const response = await axios.post(API_CONFIG.BASE_URL, requestBody, {
                headers: {
                    'accept': '*/*',
                    'accept-encoding': 'gzip, deflate, br, zstd',
                    'accept-language': 'en-US,en;q=0.9',
                    'authorization': `Bearer ${API_CONFIG.AUTH_TOKEN}`,
                    'content-type': 'application/json',
                    'origin': 'https://wix.ecwid.com',
                    'referer': 'https://wix.ecwid.com/',
                    'sec-ch-ua': '"Chromium";v="142", "Google Chrome";v="142", "Not_A Brand";v="99"',
                    'sec-ch-ua-mobile': '?0',
                    'sec-ch-ua-platform': '"Windows"',
                    'sec-fetch-dest': 'empty',
                    'sec-fetch-mode': 'cors',
                    'sec-fetch-site': 'same-site',
                    'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36'
                },
                timeout: 90000 // Increased to 90 seconds
            });

            return response.data;
        } catch (error) {
            const isTimeout = error.code === 'ECONNABORTED' || error.message.includes('timeout');
            const isLastAttempt = attempt === retries;

            if (isLastAttempt) {
                console.error(`Error making API request after ${retries} attempts:`, error.message);
                if (error.response) {
                    console.error('Response status:', error.response.status);
                    console.error('Response data:', error.response.data);
                }
                throw error;
            } else if (isTimeout) {
                console.warn(`Request timeout (attempt ${attempt}/${retries}), will retry...`);
            } else {
                console.warn(`Request failed (attempt ${attempt}/${retries}): ${error.message}, will retry...`);
            }
        }
    }
}

// Parse HTML description to extract watch details
const parseDescription = (descriptionHtml) => {
    const result = {
        brand: '',
        model: '',
        referenceNumber: '',
        year: null,
        condition: 'worn',
        originalBox: false,
        originalPaper: false,
        location: ''
    };

    if (!descriptionHtml) return result;

    // Extract table rows - handle cases with colspan and nested elements
    const rowRegex = /<tr>[\s\S]*?<td[^>]*><strong>([^<]+)<\/strong><\/td>[\s\S]*?<td[^>]*>([\s\S]*?)<\/td>[\s\S]*?<\/tr>/gi;
    let match;

    while ((match = rowRegex.exec(descriptionHtml)) !== null) {
        const label = match[1].trim().toLowerCase();
        let value = match[2];
        
        // Extract text from buttons before removing them
        const buttonMatches = value.match(/<button[^>]*>([\s\S]*?)<\/button>/gi);
        if (buttonMatches && buttonMatches.length > 0) {
            // Extract text from all buttons and join with space
            const buttonTexts = buttonMatches.map(button => {
                const textMatch = button.match(/>([\s\S]*?)</);
                return textMatch ? textMatch[1].trim() : '';
            }).filter(text => text.length > 0);
            if (buttonTexts.length > 0) {
                value = buttonTexts.join(' ');
            } else {
                // If no button text found, remove buttons and continue
                value = value.replace(/<button[^>]*>[\s\S]*?<\/button>/gi, '');
            }
        } else {
            // No buttons, extract text from links or get plain text
            const linkMatches = value.match(/<a[^>]*>([^<]+)<\/a>/g);
            if (linkMatches && linkMatches.length > 0) {
                // Extract text from all links and join with space
                value = linkMatches.map(link => {
                    const textMatch = link.match(/>([^<]+)</);
                    return textMatch ? textMatch[1] : '';
                }).join(' ').trim();
            } else {
                // Remove all HTML tags
                value = value.replace(/<[^>]+>/g, '');
            }
        }
        
        // Clean up HTML entities and whitespace
        value = value.replace(/&amp;/g, '&')
                    .replace(/&nbsp;/g, ' ')
                    .replace(/&lt;/g, '<')
                    .replace(/&gt;/g, '>')
                    .replace(/\s+/g, ' ')
                    .trim();

        switch (label) {
            case 'brand':
                result.brand = value;
                break;
            case 'model':
                result.model = value;
                break;
            case 'reference number':
                // For reference number, take only the first part before any parentheses
                // The format is usually "210.32.42.20.03.001 (James Bond)"
                result.referenceNumber = value.split(/\s*\(/)[0].trim();
                break;
            case 'year of production':
                if (value.toLowerCase() !== 'unknown') {
                    const year = parseInt(value);
                    result.year = isNaN(year) ? null : year;
                }
                break;
            case 'condition':
                const conditionText = value.toLowerCase();
                if (conditionText.includes('new') || conditionText.includes('unworn') || 
                    conditionText.includes('like new') || conditionText.includes('mint')) {
                    result.condition = 'unworn';
                } else if (conditionText.includes('used') || conditionText.includes('very good') || 
                          conditionText.includes('good') || conditionText.includes('worn')) {
                    result.condition = 'worn';
                }
                break;
            case 'scope of delivery':
                const scopeText = value.toLowerCase();
                result.originalBox = scopeText.includes('box');
                result.originalPaper = scopeText.includes('paper') || scopeText.includes('papers');
                break;
            case 'location':
                result.location = value;
                break;
        }
    }

    return result;
}

// Parse jsonLD to extract price, currency, and watchUrl
const parseJsonLD = (jsonLDString) => {
    const result = {
        price: 0,
        currency: 'EUR',
        watchUrl: ''
    };

    if (!jsonLDString) return result;

    try {
        const jsonLD = JSON.parse(jsonLDString);
        
        // Extract watchUrl from image array or offers
        if (jsonLD.image && jsonLD.image[0] && jsonLD.image[0].url) {
            result.watchUrl = jsonLD.image[0].url;
        } else if (jsonLD.offers && jsonLD.offers.url) {
            result.watchUrl = jsonLD.offers.url;
        }

        // Extract price and currency from offers
        if (jsonLD.offers) {
            if (jsonLD.offers.priceSpecification) {
                result.price = parseFloat(jsonLD.offers.priceSpecification.price) || 0;
                result.currency = jsonLD.offers.priceSpecification.priceCurrency || 'EUR';
            } else if (jsonLD.offers.price) {
                result.price = parseFloat(jsonLD.offers.price) || 0;
                result.currency = jsonLD.offers.priceCurrency || 'EUR';
            }
        }
    } catch (error) {
        console.error('Error parsing jsonLD:', error.message);
    }

    return result;
}

// Transform product data to desired format
const transformProduct = (product, index) => {
    // Parse description
    const descriptionData = parseDescription(product.description);

    // Parse jsonLD
    const jsonLDData = parseJsonLD(product.seo?.jsonLD);

    // Extract images from mediaItems array
    const images = [];
    if (product.defaultOptionsOverrides?.variationOverrides?.mediaItems) {
        product.defaultOptionsOverrides.variationOverrides.mediaItems.forEach(item => {
            if (item.imageOriginalUrl && item.imageOriginalUrl.trim()) {
                // Avoid duplicates
                if (!images.includes(item.imageOriginalUrl)) {
                    images.push(item.imageOriginalUrl);
                }
            }
        });
    }

    return {
        index: index,
        brand: descriptionData.brand || '',
        model: descriptionData.model || '',
        referenceNumber: descriptionData.referenceNumber || '',
        year: descriptionData.year,
        price: jsonLDData.price || product.defaultOptionsOverrides?.pricesOverrides?.basePrice || 0,
        currency: jsonLDData.currency || 'EUR',
        originalBox: descriptionData.originalBox || false,
        originalPaper: descriptionData.originalPaper || false,
        condition: descriptionData.condition || 'worn',
        location: descriptionData.location || '',
        images: images,
        watchUrl: jsonLDData.watchUrl || product.urls?.directPageUrl || product.urls?.shareUrl || ''
    };
}

// Fetch all products with pagination
const fetchAllProducts = async () => {
    const allProducts = [];
    let offset = 0;
    const limit = 100; // Fetch in batches
    let hasMore = true;
    let totalCount = null;

    while (hasMore) {
        try {
            const responseData = await makeSearchRequest(offset, limit);
            
            if (responseData.products && Array.isArray(responseData.products)) {
                // Get total count from first response
                if (totalCount === null && responseData.totalProductsCount !== undefined) {
                    totalCount = responseData.totalProductsCount;
                    console.log(`Total products available: ${totalCount}`);
                }

                // Calculate how many products we still need
                const currentCount = allProducts.length;
                const remaining = totalCount ? Math.max(0, totalCount - currentCount) : null;
                
                if (remaining !== null && remaining > 0) {
                    // Only add as many products as we need
                    const productsToAdd = responseData.products.slice(0, remaining);
                    allProducts.push(...productsToAdd);
                    console.log(`Fetched ${responseData.products.length} products, added ${productsToAdd.length} (${allProducts.length}/${totalCount} total)`);
                    
                    if (allProducts.length >= totalCount) {
                        hasMore = false;
                    } else {
                        offset += limit;
                    }
                } else if (remaining === null) {
                    // Total count not known yet, add all products
                    allProducts.push(...responseData.products);
                    const fetchedCount = allProducts.length;
                    console.log(`Fetched ${responseData.products.length} products (${fetchedCount} total)`);
                    
                    if (responseData.products.length < limit) {
                        // Last page (fewer items than requested)
                        hasMore = false;
                    } else {
                        offset += limit;
                    }
                } else {
                    // We already have all products needed
                    hasMore = false;
                }
            } else {
                hasMore = false;
            }

            // Small delay between requests to avoid rate limiting
            await new Promise(resolve => setTimeout(resolve, 500));
        } catch (error) {
            console.error(`Failed to fetch page at offset ${offset} after retries:`, error.message);
            if (allProducts.length > 0) {
                console.warn(`Continuing with ${allProducts.length} products fetched so far...`);
            }
            hasMore = false;
        }
    }

    return {
        products: allProducts,
        totalProductsCount: totalCount || allProducts.length
    };
}

const scrapeWatchData = async () => {
    try {
        console.log('Starting API request to fetch all watch data...');

        // Fetch all products with pagination
        const responseData = await fetchAllProducts();

        // Log summary
        if (responseData.products && Array.isArray(responseData.products)) {
            console.log(`Total products fetched: ${responseData.products.length} out of ${responseData.totalProductsCount || 'unknown'} available`);
        } else {
            console.log('Response structure:', Object.keys(responseData));
        }

        // Transform products to desired format
        console.log('Transforming product data...');
        const watchData = responseData.products.map((product, index) => {
            return transformProduct(product, index + 1);
        });

        // Save transformed data to watchData.json in root directory
        const watchDataFile = path.join(__dirname, '..', 'watchData.json');
        fs.writeFileSync(watchDataFile, JSON.stringify(watchData, null, 2));
        console.log(`Transformed watch data saved to ${watchDataFile} (${watchData.length} items)`);

        // Send data to backend
        try {
            const response = await axios.post(config.BACK_END_URL, {
                parentUrl: config.PARENT_URL,
                watchData: watchData
            }, {
                timeout: 10000
            });
            console.log('Watch data posted successfully:', response.data);
        } catch (error) {
            console.log('Could not post to backend (this is OK if backend is not running):', error.message);
        }

        return watchData;
    } catch (error) {
        console.error('Error fetching watch data:', error.message);
        return null;
    }
}

const startScheduler = async () => {
    const SCRAPE_INTERVAL = CONFIG.CHECK_INTERVAL;

    console.log('Starting scheduler...');
    console.log(`Scraping interval: ${SCRAPE_INTERVAL / 1000 / 60 / 60} hours`);

    console.log('Running initial scrape...');
    await scrapeWatchData();

    setInterval(async () => {
        try {
            console.log('Running scheduled scrape...');
            await scrapeWatchData();
        } catch (error) {
            console.error('Error in scheduled scrape:', error.message);
        }
    }, SCRAPE_INTERVAL);
}

// Handle graceful shutdown
process.on('SIGINT', async () => {
    console.log('\nShutting down scheduler...');
    process.exit(0);
});

// Start the scheduler
startScheduler()
