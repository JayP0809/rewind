-- Stage 13.3: the fictional Acme Logistics facilities moved to American cities.
--
-- Only display names and one country code change, and only on rows that still hold the exact old
-- fixture values: the demo seed and personal workspaces that loaded the starter dataset. Facility
-- codes, zones, positions, events, counts, incidents, transaction ids and audit records are
-- untouched, so history reads the same before and after. Any other facility is left alone.

update facility set display_name = 'Los Angeles Distribution'
  where code = 'den' and display_name = 'Denver Distribution' and country_code = 'US';
update facility set display_name = 'Chicago Distribution'
  where code = 'col' and display_name = 'Columbus Fulfillment' and country_code = 'US';
update facility set display_name = 'Atlanta Distribution'
  where code = 'aus' and display_name = 'Austin Regional' and country_code = 'US';
update facility set display_name = 'Dallas Hub', country_code = 'US'
  where code = 'rtm' and display_name = 'Rotterdam Hub' and country_code = 'NL';
