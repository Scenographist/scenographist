import { getUncachableStripeClient } from './stripeClient';

async function createProducts() {
  const stripe = await getUncachableStripeClient();

  console.log('Creating Scenographist subscription products...');

  const conceptProduct = await stripe.products.create({
    name: 'Concept Plan',
    description: 'Essential scenography tools for individual designers',
    metadata: {
      tier: 'concept',
      features: 'unlimited_image_renders,basic_video,limited_cad'
    }
  });

  await stripe.prices.create({
    product: conceptProduct.id,
    unit_amount: 1900,
    currency: 'usd',
    recurring: { interval: 'month' },
  });

  console.log('Created Concept Plan:', conceptProduct.id);

  const studioProduct = await stripe.products.create({
    name: 'Studio Plan',
    description: 'Professional tools for scenography studios',
    metadata: {
      tier: 'studio',
      features: 'high_fidelity_images,unlimited_sd_video,full_cad'
    }
  });

  await stripe.prices.create({
    product: studioProduct.id,
    unit_amount: 4900,
    currency: 'usd',
    recurring: { interval: 'month' },
  });

  console.log('Created Studio Plan:', studioProduct.id);

  const productionProduct = await stripe.products.create({
    name: 'Production Plan',
    description: 'Enterprise features for production teams',
    metadata: {
      tier: 'production',
      features: 'team_collaboration,custom_features,priority_support'
    }
  });

  await stripe.prices.create({
    product: productionProduct.id,
    unit_amount: 9900,
    currency: 'usd',
    recurring: { interval: 'month' },
  });

  console.log('Created Production Plan:', productionProduct.id);

  console.log('All products created successfully!');
}

createProducts().catch(console.error);
